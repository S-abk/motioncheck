import { chromium } from 'playwright';
import {
  analyzeInspection,
  evaluateExitCode,
} from './auditor/analyzers.js';
import { DEFAULT_OBSERVE_MS, inspectPage } from './auditor/inspector.js';
import { writeReports } from './auditor/reporters.js';
import type { AuditOptions, AuditReport, ViewportSize } from './types.js';

export const VERSION = '0.1.0';
export const DEFAULT_VIEWPORT: ViewportSize = { width: 1280, height: 800 };
export { DEFAULT_OBSERVE_MS };

export async function runAudit(options: AuditOptions): Promise<AuditReport> {
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const failOn = options.failOn ?? 'error';
  const observeMs = options.observeMs ?? DEFAULT_OBSERVE_MS;

  const browser = await chromium.launch({ headless: true });
  let inspection: Awaited<ReturnType<typeof inspectPage>>;

  try {
    inspection = await inspectPage({
      url: options.url,
      viewport,
      observeMs,
      skipFlash: options.skipFlash,
      timeoutMs: options.timeoutMs,
      browser,
    });
  } finally {
    // Close the inspection browser before compositing motion-map.png so heavy
    // WebGL/canvas pages release GPU/compositor memory cleanly.
    await browser.close().catch(() => undefined);
  }

  const issues = analyzeInspection(inspection);
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;

  const summary = {
    errors,
    warnings,
    total: issues.length,
    passed: evaluateExitCode({ errors, warnings }, failOn) === 0,
    hasReducedMotionCss: inspection.hasReducedMotionCss,
    defaultAnimationCount: inspection.defaultAnimationCount,
    reducedAnimationCount: issues.filter(
      (i) => i.type === 'unreduced-animation',
    ).length,
    autoplayVideoCount: inspection.autoplayVideos.length,
    autoCarouselCount: issues.filter(
      (i) => i.type === 'autoplay-motion' && i.details?.kind === 'auto-carousel',
    ).length,
    persistentMotionCount: issues.filter(
      (i) => i.type === 'persistent-motion',
    ).length,
    flashHazardCount: issues.filter((i) => i.type === 'flash-hazard').length,
  };

  const report: AuditReport = {
    tool: 'motioncheck',
    version: VERSION,
    timestamp: new Date().toISOString(),
    url: inspection.url,
    finalUrl: inspection.finalUrl,
    title: inspection.title,
    viewport,
    summary,
    issues,
  };

  if (options.outDir) {
    return await writeReports(report, options.outDir, inspection.baseScreenshot, {
      skipScreenshot: options.skipScreenshot,
    });
  }

  return report;
}

export {
  analyzeAutoMutatingContainers,
  analyzeAutoplayVideos,
  analyzeFlashHazards,
  analyzeInspection,
  analyzePersistentMotion,
  analyzeReducedMotionCss,
  analyzeUnreducedAnimations,
  evaluateExitCode,
} from './auditor/analyzers.js';
export { inspectPage } from './auditor/inspector.js';
export {
  detectFlashHazards,
  detectPersistentMotionRegions,
  relativeLuminance,
} from './auditor/pixel.js';
export {
  MOTION_MAP_LEGEND_HEIGHT,
  buildMotionMapSvg,
  formatMarkdownReport,
  formatTerminalSummary,
  renderMotionMapPng,
  writeReports,
} from './auditor/reporters.js';
export type * from './types.js';
