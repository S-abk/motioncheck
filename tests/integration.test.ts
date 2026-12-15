import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOTION_MAP_LEGEND_HEIGHT, runAudit } from '../src/index.js';

const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures');

describe('motioncheck Playwright integration', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'motioncheck-test-'));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('detects unreduced-animation, autoplay-motion, persistent-motion, flash-hazard, and no-reduced-motion-css on broken-motion.html', async () => {
    const fixtureUrl = pathToFileURL(
      path.join(FIXTURES_DIR, 'broken-motion.html'),
    ).href;
    const outDir = path.join(tmpDir, 'broken');

    const report = await runAudit({
      url: fixtureUrl,
      outDir,
      viewport: { width: 1280, height: 800 },
      failOn: 'error',
    });

    const issueTypes = new Set(report.issues.map((i) => i.type));
    expect(issueTypes.has('unreduced-animation')).toBe(true);
    expect(issueTypes.has('autoplay-motion')).toBe(true);
    expect(issueTypes.has('persistent-motion')).toBe(true);
    expect(issueTypes.has('flash-hazard')).toBe(true);
    expect(issueTypes.has('no-reduced-motion-css')).toBe(true);

    expect(report.summary.errors).toBeGreaterThanOrEqual(4);
    expect(report.summary.autoCarouselCount).toBeGreaterThanOrEqual(1);
    expect(report.summary.warnings).toBe(1);
    expect(report.summary.passed).toBe(false);
    expect(report.summary.hasReducedMotionCss).toBe(false);

    // Verify all output artifacts exist and are valid
    expect(report.artifacts?.reportJson).toBeTruthy();
    expect(report.artifacts?.reportMd).toBeTruthy();
    expect(report.artifacts?.motionMap).toBeTruthy();

    const jsonContent = JSON.parse(
      await fs.readFile(report.artifacts!.reportJson!, 'utf8'),
    );
    expect(jsonContent.tool).toBe('motioncheck');
    expect(jsonContent.summary.errors).toBe(report.summary.errors);

    const mdContent = await fs.readFile(report.artifacts!.reportMd!, 'utf8');
    expect(mdContent).toContain('<!-- motioncheck-report -->');
    expect(mdContent).toContain('unreduced-animation');
    expect(mdContent).toContain('persistent-motion');
    expect(mdContent).toContain('flash-hazard');

    const mapBuffer = await fs.readFile(report.artifacts!.motionMap!);
    const mapPng = PNG.sync.read(mapBuffer);
    expect(mapPng.width).toBe(1280);
    expect(mapPng.height).toBe(800 + MOTION_MAP_LEGEND_HEIGHT);
  });

  it('passes accessible-motion.html with 0 errors and 0 warnings', async () => {
    const fixtureUrl = pathToFileURL(
      path.join(FIXTURES_DIR, 'accessible-motion.html'),
    ).href;
    const outDir = path.join(tmpDir, 'accessible');

    const report = await runAudit({
      url: fixtureUrl,
      outDir,
      viewport: { width: 1280, height: 800 },
      failOn: 'warning',
    });

    expect(report.summary.errors).toBe(0);
    expect(report.summary.warnings).toBe(0);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.hasReducedMotionCss).toBe(true);
    expect(report.issues).toHaveLength(0);

    expect(report.artifacts?.motionMap).toBeTruthy();
    const mapBuffer = await fs.readFile(report.artifacts!.motionMap!);
    const mapPng = PNG.sync.read(mapBuffer);
    expect(mapPng.width).toBe(1280);
    expect(mapPng.height).toBe(800 + MOTION_MAP_LEGEND_HEIGHT);
  });
});
