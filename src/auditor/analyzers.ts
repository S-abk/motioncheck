import type {
  AutoMutatingContainerInfo,
  AutoplayVideoInfo,
  BoundingBox,
  FailOnLevel,
  FlashRegion,
  InspectionData,
  MotionIssue,
  MotionRegion,
  RunningAnimationInfo,
} from '../types.js';

const DEDUP_PADDING_PX = 20;
const DEDUP_COVERAGE_RATIO = 0.5;

function padBox(box: BoundingBox, pad: number): BoundingBox {
  return {
    x: box.x - pad,
    y: box.y - pad,
    width: box.width + pad * 2,
    height: box.height + pad * 2,
  };
}

function intersectionArea(a: BoundingBox, b: BoundingBox): number {
  const xOverlap = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  const yOverlap = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  return xOverlap * yOverlap;
}

function isRegionCoveredByBoxes(
  regionBox: BoundingBox,
  existingBoxes: BoundingBox[],
): boolean {
  const regionArea = regionBox.width * regionBox.height;
  if (regionArea <= 0 || existingBoxes.length === 0) {
    return false;
  }

  const centerX = regionBox.x + regionBox.width / 2;
  const centerY = regionBox.y + regionBox.height / 2;
  let totalOverlap = 0;

  for (const box of existingBoxes) {
    const padded = padBox(box, DEDUP_PADDING_PX);
    const overlap = intersectionArea(regionBox, padded);
    if (overlap <= 0) continue;

    const singleRatio = overlap / regionArea;
    if (singleRatio >= DEDUP_COVERAGE_RATIO) {
      return true;
    }

    const centerInside =
      centerX >= padded.x &&
      centerX <= padded.x + padded.width &&
      centerY >= padded.y &&
      centerY <= padded.y + padded.height;
    if (centerInside && singleRatio >= 0.35) {
      return true;
    }

    totalOverlap += overlap;
  }

  return totalOverlap / regionArea >= DEDUP_COVERAGE_RATIO;
}

export function analyzeUnreducedAnimations(
  animations: RunningAnimationInfo[],
): MotionIssue[] {
  const seen = new Set<string>();
  const issues: MotionIssue[] = [];

  for (const anim of animations) {
    const key = `${anim.selector}::${anim.animationName}::${Math.round(anim.box.x)},${Math.round(anim.box.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const durationLabel =
      anim.durationMs === 'infinite' || anim.iterations === 'infinite'
        ? 'infinite'
        : `${Math.round(anim.durationMs)}ms`;

    issues.push({
      type: 'unreduced-animation',
      severity: 'error',
      wcag: 'WCAG 2.3.3',
      title: 'Unreduced animation continues under prefers-reduced-motion',
      message: `Element "${anim.selector}" runs ${anim.type} "${anim.animationName}" (${durationLabel}) even when prefers-reduced-motion: reduce is active.`,
      selector: anim.selector,
      box: anim.box,
      details: {
        animationName: anim.animationName,
        animationType: anim.type,
        durationMs: anim.durationMs,
        iterations: anim.iterations,
        playState: anim.playState,
      },
    });
  }

  return issues;
}

export function analyzeAutoplayVideos(
  videos: AutoplayVideoInfo[],
): MotionIssue[] {
  return videos.map((video) => {
    const durationLabel = video.loop
      ? 'looping'
      : video.durationSec !== null
        ? `${video.durationSec.toFixed(1)}s`
        : 'continuous';

    return {
      type: 'autoplay-motion',
      severity: 'error',
      wcag: 'WCAG 2.2.2',
      title: 'Autoplaying video persists under prefers-reduced-motion',
      message: `Video "${video.selector}" is actively playing (${durationLabel}) when prefers-reduced-motion: reduce is enabled.`,
      selector: video.selector,
      box: video.box,
      details: {
        src: video.src,
        loop: video.loop,
        autoplay: video.autoplay,
        muted: video.muted,
        durationSec: video.durationSec,
      },
    };
  });
}

export function analyzeAutoMutatingContainers(
  containers: AutoMutatingContainerInfo[],
): MotionIssue[] {
  const seen = new Set<string>();
  const issues: MotionIssue[] = [];

  for (const container of containers) {
    const key = `${container.selector}::${Math.round(container.box.x)},${Math.round(container.box.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const foldNote = container.belowFold ? ' (below the fold)' : '';
    issues.push({
      type: 'autoplay-motion',
      severity: 'error',
      wcag: 'WCAG 2.2.2',
      title: 'Auto-advancing carousel or rotating content lacks pause control',
      message: `Container "${container.selector}"${foldNote} automatically mutated visible content (${container.mutationCount} mutations across ${container.distinctTargets} target(s)) under prefers-reduced-motion: reduce without a visible pause/stop control.`,
      selector: container.selector,
      box: container.box,
      details: {
        kind: 'auto-carousel',
        mutationCount: container.mutationCount,
        distinctTargets: container.distinctTargets,
        burstCount: container.burstCount,
        attributes: container.attributes,
        belowFold: container.belowFold,
      },
    });
  }

  return issues;
}

export function analyzePersistentMotion(
  regions: MotionRegion[],
  coveredBoxes: BoundingBox[],
): MotionIssue[] {
  const issues: MotionIssue[] = [];

  for (const region of regions) {
    if (isRegionCoveredByBoxes(region.box, coveredBoxes)) {
      continue;
    }

    issues.push({
      type: 'persistent-motion',
      severity: 'error',
      wcag: 'WCAG 2.3.3 / 2.2.2',
      title: 'Persistent pixel motion detected under prefers-reduced-motion',
      message: `Region (${region.box.x},${region.box.y} ${region.box.width}×${region.box.height}, ${region.area.toLocaleString('en-US')}px²) kept changing across ${region.activeIntervals}/${region.totalIntervals} intervals under prefers-reduced-motion: reduce.`,
      box: region.box,
      details: {
        area: region.area,
        tileCount: region.tileCount,
        activeIntervals: region.activeIntervals,
        totalIntervals: region.totalIntervals,
        intensity: region.intensity,
      },
    });
  }

  return issues;
}

export function analyzeFlashHazards(regions: FlashRegion[]): MotionIssue[] {
  return regions.map((region) => ({
    type: 'flash-hazard',
    severity: 'error',
    wcag: 'WCAG 2.3.1',
    title: 'Potential seizure-inducing flash hazard detected',
    message: `Region (${region.box.x},${region.box.y} ${region.box.width}×${region.box.height}, ${region.area.toLocaleString('en-US')}px²) underwent ${region.maxReversalsPerSecond} high-contrast luminance reversals (max ΔL=${region.maxLuminanceDelta}) within ${region.windowMs}ms.`,
    box: region.box,
    details: {
      area: region.area,
      tileCount: region.tileCount,
      maxReversalsPerSecond: region.maxReversalsPerSecond,
      maxLuminanceDelta: region.maxLuminanceDelta,
      windowMs: region.windowMs,
    },
  }));
}

export function analyzeReducedMotionCss(data: {
  hasReducedMotionCss: boolean;
  defaultAnimationCount: number;
  runningAnimations: RunningAnimationInfo[];
  autoMutatingContainers?: AutoMutatingContainerInfo[];
  persistentMotionRegions: MotionRegion[];
  flashRegions: FlashRegion[];
}): MotionIssue[] {
  const hasAnyMotion =
    data.defaultAnimationCount > 0 ||
    data.runningAnimations.length > 0 ||
    (data.autoMutatingContainers?.length ?? 0) > 0 ||
    data.persistentMotionRegions.length > 0 ||
    data.flashRegions.length > 0;

  if (data.hasReducedMotionCss || !hasAnyMotion) {
    return [];
  }

  return [
    {
      type: 'no-reduced-motion-css',
      severity: 'warning',
      wcag: 'WCAG 2.3.3',
      title: 'No prefers-reduced-motion CSS media query detected',
      message:
        'Loaded stylesheets contain no @media (prefers-reduced-motion) rules, yet the page exhibits motion or animations.',
      details: {
        defaultAnimationCount: data.defaultAnimationCount,
      },
    },
  ];
}

export function analyzeInspection(data: InspectionData): MotionIssue[] {
  const unreducedIssues = analyzeUnreducedAnimations(data.runningAnimations);
  const autoplayVideoIssues = analyzeAutoplayVideos(data.autoplayVideos);
  const autoplayCarouselIssues = analyzeAutoMutatingContainers(
    data.autoMutatingContainers ?? [],
  );
  const autoplayIssues = [...autoplayVideoIssues, ...autoplayCarouselIssues];

  const coveredBoxes: BoundingBox[] = [
    ...unreducedIssues.flatMap((i) => (i.box ? [i.box] : [])),
    ...autoplayIssues.flatMap((i) => (i.box ? [i.box] : [])),
  ];

  const persistentIssues = analyzePersistentMotion(
    data.persistentMotionRegions,
    coveredBoxes,
  );
  const flashIssues = analyzeFlashHazards(data.flashRegions);
  const cssIssues = analyzeReducedMotionCss(data);

  return [
    ...unreducedIssues,
    ...autoplayIssues,
    ...persistentIssues,
    ...flashIssues,
    ...cssIssues,
  ];
}

export function evaluateExitCode(
  summary: { errors: number; warnings: number },
  failOn: FailOnLevel = 'error',
): number {
  if (failOn === 'none') return 0;
  if (failOn === 'warning') {
    return summary.errors > 0 || summary.warnings > 0 ? 1 : 0;
  }
  return summary.errors > 0 ? 1 : 0;
}
