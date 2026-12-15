import { describe, expect, it } from 'vitest';
import {
  analyzeAutoMutatingContainers,
  analyzeAutoplayVideos,
  analyzeFlashHazards,
  analyzeInspection,
  analyzePersistentMotion,
  analyzeReducedMotionCss,
  analyzeUnreducedAnimations,
  evaluateExitCode,
} from '../src/auditor/analyzers.js';
import type { InspectionData } from '../src/types.js';

function baseInspection(overrides: Partial<InspectionData> = {}): InspectionData {
  return {
    url: 'https://example.com',
    finalUrl: 'https://example.com/',
    title: 'Example',
    viewport: { width: 1280, height: 800 },
    hasReducedMotionCss: true,
    defaultAnimationCount: 0,
    runningAnimations: [],
    autoplayVideos: [],
    autoMutatingContainers: [],
    persistentMotionRegions: [],
    flashRegions: [],
    baseScreenshot: null,
    ...overrides,
  };
}

describe('analyzers', () => {
  it('flags unreduced animations as WCAG 2.3.3 errors and deduplicates identical selectors', () => {
    const issues = analyzeUnreducedAnimations([
      {
        selector: 'div.hero-badge',
        animationName: 'hero-spin',
        type: 'css-animation',
        durationMs: 'infinite',
        iterations: 'infinite',
        playState: 'running',
        box: { x: 100, y: 120, width: 140, height: 140 },
      },
      {
        selector: 'div.hero-badge',
        animationName: 'hero-spin',
        type: 'css-animation',
        durationMs: 'infinite',
        iterations: 'infinite',
        playState: 'running',
        box: { x: 100, y: 120, width: 140, height: 140 },
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('unreduced-animation');
    expect(issues[0].severity).toBe('error');
    expect(issues[0].wcag).toBe('WCAG 2.3.3');
  });

  it('flags autoplaying videos as WCAG 2.2.2 errors', () => {
    const issues = analyzeAutoplayVideos([
      {
        selector: 'video#bg-reel',
        src: 'https://example.com/bg.mp4',
        loop: true,
        autoplay: true,
        muted: true,
        durationSec: 18,
        box: { x: 0, y: 0, width: 640, height: 360 },
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('autoplay-motion');
    expect(issues[0].severity).toBe('error');
    expect(issues[0].wcag).toBe('WCAG 2.2.2');
  });

  it('flags auto-advancing carousels (including below the fold) as WCAG 2.2.2 autoplay-motion errors', () => {
    const issues = analyzeAutoMutatingContainers([
      {
        selector: 'div#vertical-carousel',
        mutationCount: 16,
        distinctTargets: 3,
        burstCount: 2,
        attributes: ['style', 'class'],
        belowFold: true,
        box: { x: 159, y: 820, width: 552, height: 526 },
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('autoplay-motion');
    expect(issues[0].severity).toBe('error');
    expect(issues[0].wcag).toBe('WCAG 2.2.2');
    expect(issues[0].message).toContain('below the fold');
  });

  it('deduplicates persistent-motion regions already covered by unreduced-animation or autoplay-motion boxes', () => {
    const covered = [{ x: 100, y: 100, width: 140, height: 140 }];
    const issues = analyzePersistentMotion(
      [
        // Overlaps the unreduced animation box -> should be deduplicated
        {
          box: { x: 96, y: 96, width: 160, height: 160 },
          area: 25600,
          tileCount: 100,
          activeIntervals: 5,
          totalIntervals: 5,
          intensity: 0.35,
        },
        // Distinct rAF moving banner elsewhere -> should be reported
        {
          box: { x: 48, y: 464, width: 640, height: 80 },
          area: 51200,
          tileCount: 200,
          activeIntervals: 5,
          totalIntervals: 5,
          intensity: 0.42,
        },
      ],
      covered,
    );

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('persistent-motion');
    expect(issues[0].wcag).toBe('WCAG 2.3.3 / 2.2.2');
    expect(issues[0].box).toEqual({ x: 48, y: 464, width: 640, height: 80 });
  });

  it('flags flash hazards as WCAG 2.3.1 errors', () => {
    const issues = analyzeFlashHazards([
      {
        box: { x: 800, y: 120, width: 256, height: 256 },
        area: 65536,
        tileCount: 64,
        maxReversalsPerSecond: 5,
        maxLuminanceDelta: 0.99,
        windowMs: 840,
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('flash-hazard');
    expect(issues[0].severity).toBe('error');
    expect(issues[0].wcag).toBe('WCAG 2.3.1');
  });

  it('emits no-reduced-motion-css warning when motion exists without a media query', () => {
    const warnIssues = analyzeReducedMotionCss({
      hasReducedMotionCss: false,
      defaultAnimationCount: 2,
      runningAnimations: [],
      persistentMotionRegions: [],
      flashRegions: [],
    });
    expect(warnIssues).toHaveLength(1);
    expect(warnIssues[0].type).toBe('no-reduced-motion-css');
    expect(warnIssues[0].severity).toBe('warning');

    const staticIssues = analyzeReducedMotionCss({
      hasReducedMotionCss: false,
      defaultAnimationCount: 0,
      runningAnimations: [],
      persistentMotionRegions: [],
      flashRegions: [],
    });
    expect(staticIssues).toHaveLength(0);
  });

  it('runs all 5 analyzers together cleanly in analyzeInspection', () => {
    const issues = analyzeInspection(
      baseInspection({
        hasReducedMotionCss: false,
        defaultAnimationCount: 1,
        runningAnimations: [
          {
            selector: 'div.hero-badge',
            animationName: 'hero-spin',
            type: 'css-animation',
            durationMs: 'infinite',
            iterations: 'infinite',
            playState: 'running',
            box: { x: 100, y: 100, width: 140, height: 140 },
          },
        ],
        autoplayVideos: [
          {
            selector: 'video.hero',
            src: 'hero.mp4',
            loop: true,
            autoplay: true,
            muted: true,
            durationSec: 12,
            box: { x: 350, y: 100, width: 320, height: 180 },
          },
        ],
        persistentMotionRegions: [
          // Covered by hero-badge -> deduplicated
          {
            box: { x: 96, y: 96, width: 144, height: 144 },
            area: 20736,
            tileCount: 81,
            activeIntervals: 4,
            totalIntervals: 5,
            intensity: 0.3,
          },
          // Covered by video.hero -> deduplicated
          {
            box: { x: 352, y: 96, width: 320, height: 192 },
            area: 61440,
            tileCount: 240,
            activeIntervals: 4,
            totalIntervals: 5,
            intensity: 0.25,
          },
          // Separate banner -> kept
          {
            box: { x: 48, y: 460, width: 800, height: 80 },
            area: 64000,
            tileCount: 250,
            activeIntervals: 5,
            totalIntervals: 5,
            intensity: 0.45,
          },
        ],
        flashRegions: [
          {
            box: { x: 800, y: 100, width: 256, height: 256 },
            area: 65536,
            tileCount: 64,
            maxReversalsPerSecond: 4,
            maxLuminanceDelta: 1,
            windowMs: 720,
          },
        ],
      }),
    );

    const types = issues.map((i) => i.type);
    expect(types).toEqual([
      'unreduced-animation',
      'autoplay-motion',
      'persistent-motion',
      'flash-hazard',
      'no-reduced-motion-css',
    ]);
  });

  it('evaluates fail-on exit codes accurately', () => {
    expect(evaluateExitCode({ errors: 1, warnings: 0 }, 'error')).toBe(1);
    expect(evaluateExitCode({ errors: 0, warnings: 1 }, 'error')).toBe(0);
    expect(evaluateExitCode({ errors: 0, warnings: 1 }, 'warning')).toBe(1);
    expect(evaluateExitCode({ errors: 2, warnings: 3 }, 'none')).toBe(0);
    expect(evaluateExitCode({ errors: 0, warnings: 0 }, 'warning')).toBe(0);
  });
});
