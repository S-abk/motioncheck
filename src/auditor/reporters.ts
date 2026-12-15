import fs from 'node:fs/promises';
import path from 'node:path';
import pc from 'picocolors';
import { chromium, type Browser } from 'playwright';
import { PNG } from 'pngjs';
import type { AuditReport, BoundingBox, IssueType, MotionIssue } from '../types.js';

export const MOTION_MAP_LEGEND_HEIGHT = 56;

interface OverlayStyle {
  stroke: string;
  fill: string;
  labelBg: string;
  labelText: string;
  label: string;
  dashArray?: string;
}

const OVERLAY_STYLES: Record<Exclude<IssueType, 'no-reduced-motion-css'>, OverlayStyle> = {
  'unreduced-animation': {
    stroke: '#f97316',
    fill: 'rgba(249, 115, 22, 0.16)',
    labelBg: '#ea580c',
    labelText: '#ffffff',
    label: 'UNREDUCED',
  },
  'autoplay-motion': {
    stroke: '#f97316',
    fill: 'rgba(249, 115, 22, 0.18)',
    labelBg: '#ea580c',
    labelText: '#ffffff',
    label: 'AUTOPLAY',
  },
  'persistent-motion': {
    stroke: '#ef4444',
    fill: 'rgba(239, 68, 68, 0.24)',
    labelBg: '#dc2626',
    labelText: '#ffffff',
    label: 'MOTION',
  },
  'flash-hazard': {
    stroke: '#d946ef',
    fill: 'rgba(217, 70, 239, 0.22)',
    labelBg: '#c026d3',
    labelText: '#ffffff',
    label: 'FLASH HAZARD',
    dashArray: '8 4',
  },
};

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function clampBoxToViewport(
  box: BoundingBox,
  width: number,
  height: number,
): BoundingBox | null {
  const x1 = Math.max(0, Math.min(width, box.x));
  const y1 = Math.max(0, Math.min(height, box.y));
  const x2 = Math.max(0, Math.min(width, box.x + box.width));
  const y2 = Math.max(0, Math.min(height, box.y + box.height));
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 2 || h < 2) return null;
  return { x: x1, y: y1, width: w, height: h };
}

/**
 * Build a non-destructive SVG overlay for motion-map.png with a top legend bar
 * and color-coded bounding boxes offset below the legend.
 */
export function buildMotionMapSvg(
  report: AuditReport,
  imageWidth: number,
  imageHeight: number,
): string {
  const totalHeight = imageHeight + MOTION_MAP_LEGEND_HEIGHT;
  const statusColor = report.summary.errors > 0 ? '#ef4444' : report.summary.warnings > 0 ? '#f59e0b' : '#22c55e';
  const statusLabel =
    report.summary.errors > 0
      ? `${report.summary.errors} ERROR${report.summary.errors === 1 ? '' : 'S'}`
      : report.summary.warnings > 0
        ? `${report.summary.warnings} WARNING${report.summary.warnings === 1 ? '' : 'S'}`
        : 'PASS';

  const boxesSvg: string[] = [];
  const placedBadges: Array<{ x: number; y: number; w: number; h: number }> = [];

  for (const issue of report.issues) {
    if (!issue.box || issue.type === 'no-reduced-motion-css') continue;
    const clamped = clampBoxToViewport(issue.box, imageWidth, imageHeight);
    if (!clamped) continue;

    const style = OVERLAY_STYLES[issue.type];
    const rx = clamped.x;
    const ry = clamped.y + MOTION_MAP_LEGEND_HEIGHT;
    const rw = clamped.width;
    const rh = clamped.height;

    const labelText = style.label;
    const badgeW = Math.max(74, labelText.length * 8 + 16);
    const badgeH = 20;
    let badgeX = Math.max(2, Math.min(imageWidth - badgeW - 2, rx));
    let badgeY =
      ry - badgeH - 2 >= MOTION_MAP_LEGEND_HEIGHT + 2
        ? ry - badgeH - 2
        : Math.min(totalHeight - badgeH - 2, ry + 2);

    // Avoid overlapping previously placed label pills
    for (const prev of placedBadges) {
      const overlaps =
        badgeX < prev.x + prev.w + 4 &&
        badgeX + badgeW + 4 > prev.x &&
        badgeY < prev.y + prev.h + 2 &&
        badgeY + badgeH + 2 > prev.y;
      if (overlaps) {
        if (prev.x + prev.w + 6 + badgeW <= imageWidth - 2) {
          badgeX = prev.x + prev.w + 6;
        } else {
          badgeY = Math.min(totalHeight - badgeH - 2, prev.y + prev.h + 4);
        }
      }
    }
    placedBadges.push({ x: badgeX, y: badgeY, w: badgeW, h: badgeH });

    const dashAttr = style.dashArray ? ` stroke-dasharray="${style.dashArray}"` : '';

    boxesSvg.push(
      `  <g class="issue-${issue.type}">`,
      `    <rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="${style.fill}" stroke="${style.stroke}" stroke-width="3"${dashAttr} rx="2" />`,
      `    <rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" fill="${style.labelBg}" rx="3" />`,
      `    <text x="${badgeX + 8}" y="${badgeY + 14}" fill="${style.labelText}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" letter-spacing="0.4">${escapeXml(labelText)}</text>`,
      `  </g>`,
    );
  }

  const shortUrl =
    report.finalUrl.length > 52
      ? `${report.finalUrl.slice(0, 49)}...`
      : report.finalUrl;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${totalHeight}" viewBox="0 0 ${imageWidth} ${totalHeight}">`,
    `  <!-- Top Legend Bar (Non-destructive) -->`,
    `  <rect x="0" y="0" width="${imageWidth}" height="${MOTION_MAP_LEGEND_HEIGHT}" fill="#0f172a" />`,
    `  <line x1="0" y1="${MOTION_MAP_LEGEND_HEIGHT - 1}" x2="${imageWidth}" y2="${MOTION_MAP_LEGEND_HEIGHT - 1}" stroke="#334155" stroke-width="1" />`,
    `  <text x="18" y="25" fill="#f8fafc" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="15" font-weight="700">motioncheck</text>`,
    `  <rect x="122" y="11" width="96" height="20" rx="10" fill="${statusColor}" />`,
    `  <text x="170" y="25" text-anchor="middle" fill="#ffffff" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11" font-weight="700">${escapeXml(statusLabel)}</text>`,
    `  <text x="18" y="45" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11">${escapeXml(shortUrl)}</text>`,
    `  <!-- Legend Swatches -->`,
    `  <g transform="translate(${Math.max(460, imageWidth - 540)}, 17)">`,
    `    <rect x="0" y="0" width="14" height="14" rx="2" fill="rgba(249,115,22,0.35)" stroke="#f97316" stroke-width="2" />`,
    `    <text x="20" y="11" fill="#e2e8f0" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600">UNREDUCED / AUTOPLAY</text>`,
    `    <rect x="195" y="0" width="14" height="14" rx="2" fill="rgba(239,68,68,0.4)" stroke="#ef4444" stroke-width="2" />`,
    `    <text x="215" y="11" fill="#e2e8f0" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600">MOTION</text>`,
    `    <rect x="290" y="0" width="14" height="14" rx="2" fill="rgba(217,70,239,0.4)" stroke="#d946ef" stroke-width="2" stroke-dasharray="4 2" />`,
    `    <text x="310" y="11" fill="#e2e8f0" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600">FLASH HAZARD</text>`,
    `  </g>`,
    ...boxesSvg,
    `</svg>`,
  ].join('\n');
}

/**
 * Render non-destructive SVG overlay on top of baseScreenshot to motion-map.png.
 */
export async function renderMotionMapPng(
  baseScreenshot: Buffer,
  report: AuditReport,
  outPath: string,
  browser?: Browser,
): Promise<string> {
  const decoded = PNG.sync.read(baseScreenshot);
  const width = decoded.width;
  const height = decoded.height;
  const totalHeight = height + MOTION_MAP_LEGEND_HEIGHT;
  const svg = buildMotionMapSvg(report, width, height);
  const dataUri = `data:image/png;base64,${baseScreenshot.toString('base64')}`;

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${width}px; height: ${totalHeight}px; overflow: hidden; background: #0f172a; }
  .stage { position: relative; width: ${width}px; height: ${totalHeight}px; }
  .base { position: absolute; top: ${MOTION_MAP_LEGEND_HEIGHT}px; left: 0; width: ${width}px; height: ${height}px; display: block; }
  .overlay { position: absolute; top: 0; left: 0; width: ${width}px; height: ${totalHeight}px; pointer-events: none; }
</style>
</head>
<body>
  <div class="stage">
    <img class="base" src="${dataUri}" alt="Base screenshot" />
    <div class="overlay">${svg}</div>
  </div>
</body>
</html>`;

  const ownsBrowser = !browser;
  const activeBrowser = browser ?? (await chromium.launch({ headless: true }));

  try {
    const context = await activeBrowser.newContext({
      viewport: { width, height: totalHeight },
      deviceScaleFactor: 1,
    });
    try {
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await page.screenshot({
        path: outPath,
        type: 'png',
        clip: { x: 0, y: 0, width, height: totalHeight },
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  } finally {
    if (ownsBrowser) {
      await activeBrowser.close().catch(() => undefined);
    }
  }

  return outPath;
}

export function formatMarkdownReport(report: AuditReport): string {
  const statusBadge =
    report.summary.errors > 0
      ? '❌ Failed'
      : report.summary.warnings > 0
        ? '⚠️ Passed with Warnings'
        : '✅ Passed';

  const lines: string[] = [
    '<!-- motioncheck-report -->',
    `# motioncheck Accessibility Audit — ${statusBadge}`,
    '',
    `- **URL:** \`${report.finalUrl}\``,
    `- **Viewport:** \`${report.viewport.width}×${report.viewport.height}\``,
    `- **Reduced-Motion CSS:** ${report.summary.hasReducedMotionCss ? '✅ Detected' : '⚠️ None detected'}`,
    `- **Audited At:** \`${report.timestamp}\``,
    '',
    '## Summary',
    '',
    '| Metric | Count |',
    '| --- | ---: |',
    `| Errors | ${report.summary.errors} |`,
    `| Warnings | ${report.summary.warnings} |`,
    `| Unreduced Animations | ${report.summary.reducedAnimationCount} |`,
    `| Autoplay Videos | ${report.summary.autoplayVideoCount} |`,
    `| Auto-Advancing Carousels | ${report.summary.autoCarouselCount} |`,
    `| Persistent Motion Regions | ${report.summary.persistentMotionCount} |`,
    `| Flash Hazards | ${report.summary.flashHazardCount} |`,
    '',
  ];

  if (report.issues.length === 0) {
    lines.push(
      '## Findings',
      '',
      'No vestibular or seizure-safety issues were detected. The page respects `prefers-reduced-motion: reduce` and shows no flash hazards.',
      '',
    );
  } else {
    lines.push(
      '## Findings',
      '',
      '| Severity | Issue Type | WCAG | Target / Region | Details |',
      '| --- | --- | --- | --- | --- |',
    );

    for (const issue of report.issues) {
      const sevIcon = issue.severity === 'error' ? '🔴 error' : '🟡 warning';
      const target = formatIssueTarget(issue);
      const safeMessage = issue.message.replace(/\|/g, '\\|');
      lines.push(
        `| ${sevIcon} | \`${issue.type}\` | ${issue.wcag} | ${target} | ${safeMessage} |`,
      );
    }
    lines.push('');
  }

  lines.push(
    '## Remediation Checklist',
    '',
    '- Wrap decorative CSS animations and transitions in `@media (prefers-reduced-motion: reduce) { animation: none; transition: none; }` (WCAG 2.3.3).',
    '- Guard JavaScript `requestAnimationFrame` loops and autoplaying `<video>` elements with `window.matchMedia("(prefers-reduced-motion: reduce)").matches` (WCAG 2.3.3 / 2.2.2).',
    '- Eliminate high-contrast luminance flashes occurring 3 or more times per second over large areas (WCAG 2.3.1).',
    '',
  );

  return lines.join('\n');
}

function formatIssueTarget(issue: MotionIssue): string {
  if (issue.selector) {
    return `\`${issue.selector.replace(/\|/g, '\\|')}\``;
  }
  if (issue.box) {
    return `\`(${issue.box.x},${issue.box.y}) ${issue.box.width}×${issue.box.height}\``;
  }
  return 'Document';
}

export async function writeReports(
  report: AuditReport,
  outDir: string,
  baseScreenshot: Buffer | null,
  options: { skipScreenshot?: boolean; browser?: Browser } = {},
): Promise<AuditReport> {
  const resolvedDir = path.resolve(outDir);
  await fs.mkdir(resolvedDir, { recursive: true });

  const reportJsonPath = path.join(resolvedDir, 'report.json');
  const reportMdPath = path.join(resolvedDir, 'report.md');
  const motionMapPath = path.join(resolvedDir, 'motion-map.png');

  const artifacts: NonNullable<AuditReport['artifacts']> = {
    reportJson: reportJsonPath,
    reportMd: reportMdPath,
  };

  let finalReport: AuditReport = {
    ...report,
    artifacts,
  };

  // Always write report.json and report.md BEFORE attempting motion-map.png
  // so structured audit output is preserved even if screenshot compositing fails.
  await fs.writeFile(
    reportJsonPath,
    `${JSON.stringify(finalReport, null, 2)}\n`,
    'utf8',
  );
  await fs.writeFile(reportMdPath, formatMarkdownReport(finalReport), 'utf8');

  if (!options.skipScreenshot && baseScreenshot) {
    let rendered = false;
    let lastError: unknown = null;

    try {
      await renderMotionMapPng(
        baseScreenshot,
        finalReport,
        motionMapPath,
        options.browser,
      );
      rendered = true;
    } catch (firstErr) {
      lastError = firstErr;
      // Retry once with a fresh isolated Chromium instance (clears heavy WebGL GPU state)
      try {
        await renderMotionMapPng(
          baseScreenshot,
          finalReport,
          motionMapPath,
          undefined,
        );
        rendered = true;
      } catch (retryErr) {
        lastError = retryErr;
      }
    }

    if (rendered) {
      finalReport = {
        ...finalReport,
        artifacts: {
          ...artifacts,
          motionMap: motionMapPath,
        },
      };
      await fs.writeFile(
        reportJsonPath,
        `${JSON.stringify(finalReport, null, 2)}\n`,
        'utf8',
      );
    } else {
      const msg =
        lastError instanceof Error ? lastError.message : String(lastError);
      process.stderr.write(
        `${pc.yellow('motioncheck warning:')} failed to render motion-map.png (${msg}); report.json and report.md were saved intact.\n`,
      );
    }
  }

  return finalReport;
}

export function formatTerminalSummary(report: AuditReport): string {
  const lines: string[] = [];
  const header = pc.bold(pc.magenta('motioncheck'));
  const status =
    report.summary.errors > 0
      ? pc.bgRed(pc.white(pc.bold(' FAIL ')))
      : report.summary.warnings > 0
        ? pc.bgYellow(pc.black(pc.bold(' WARN ')))
        : pc.bgGreen(pc.black(pc.bold(' PASS ')));

  lines.push('');
  lines.push(`${header} ${status} ${pc.dim(report.finalUrl)}`);
  lines.push(
    pc.dim(
      `Viewport: ${report.viewport.width}×${report.viewport.height} | Reduced-motion CSS: ${report.summary.hasReducedMotionCss ? 'yes' : 'no'}`,
    ),
  );
  lines.push('');

  if (report.issues.length === 0) {
    lines.push(pc.green('  ✔ 0 errors, 0 warnings — accessible motion configuration!'));
  } else {
    for (const issue of report.issues) {
      const badge =
        issue.severity === 'error'
          ? pc.red(pc.bold('ERROR'))
          : pc.yellow(pc.bold('WARN '));
      const typeLabel = pc.cyan(issue.type);
      const wcagLabel = pc.dim(`[${issue.wcag}]`);
      lines.push(`  ${badge} ${typeLabel} ${wcagLabel}`);
      lines.push(`        ${issue.message}`);
    }
  }

  lines.push('');
  lines.push(
    `  Summary: ${pc.red(`${report.summary.errors} error(s)`)} · ${pc.yellow(`${report.summary.warnings} warning(s)`)}`,
  );

  if (report.artifacts) {
    lines.push('');
    lines.push(pc.dim('  Artifacts:'));
    if (report.artifacts.reportJson) {
      lines.push(`    JSON:       ${pc.underline(report.artifacts.reportJson)}`);
    }
    if (report.artifacts.reportMd) {
      lines.push(`    Markdown:   ${pc.underline(report.artifacts.reportMd)}`);
    }
    if (report.artifacts.motionMap) {
      lines.push(`    Motion Map: ${pc.underline(report.artifacts.motionMap)}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
