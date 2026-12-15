export type IssueSeverity = 'error' | 'warning';

export type FailOnLevel = 'error' | 'warning' | 'none';

export type IssueType =
  | 'unreduced-animation'
  | 'autoplay-motion'
  | 'persistent-motion'
  | 'flash-hazard'
  | 'no-reduced-motion-css';

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface AuditOptions {
  url: string;
  outDir?: string;
  viewport?: ViewportSize;
  failOn?: FailOnLevel;
  observeMs?: number;
  skipScreenshot?: boolean;
  skipFlash?: boolean;
  timeoutMs?: number;
}

export interface RunningAnimationInfo {
  selector: string;
  animationName: string;
  type: 'css-animation' | 'css-transition' | 'web-animation';
  durationMs: number | 'infinite';
  iterations: number | 'infinite';
  playState: string;
  box: BoundingBox;
}

export interface AutoplayVideoInfo {
  selector: string;
  src: string;
  loop: boolean;
  autoplay: boolean;
  muted: boolean;
  durationSec: number | null;
  box: BoundingBox;
}

export interface AutoMutatingContainerInfo {
  selector: string;
  mutationCount: number;
  distinctTargets: number;
  burstCount: number;
  attributes: string[];
  belowFold: boolean;
  box: BoundingBox;
}

export interface MotionRegion {
  box: BoundingBox;
  area: number;
  tileCount: number;
  activeIntervals: number;
  totalIntervals: number;
  intensity: number;
}

export interface FlashRegion {
  box: BoundingBox;
  area: number;
  tileCount: number;
  maxReversalsPerSecond: number;
  maxLuminanceDelta: number;
  windowMs: number;
}

export interface MotionIssue {
  type: IssueType;
  severity: IssueSeverity;
  wcag: string;
  title: string;
  message: string;
  selector?: string;
  box?: BoundingBox;
  details?: Record<string, unknown>;
}

export interface InspectionData {
  url: string;
  finalUrl: string;
  title: string;
  viewport: ViewportSize;
  hasReducedMotionCss: boolean;
  defaultAnimationCount: number;
  runningAnimations: RunningAnimationInfo[];
  autoplayVideos: AutoplayVideoInfo[];
  autoMutatingContainers: AutoMutatingContainerInfo[];
  persistentMotionRegions: MotionRegion[];
  flashRegions: FlashRegion[];
  baseScreenshot: Buffer | null;
  screenshotFailed?: boolean;
}

export interface AuditSummary {
  errors: number;
  warnings: number;
  total: number;
  passed: boolean;
  hasReducedMotionCss: boolean;
  defaultAnimationCount: number;
  reducedAnimationCount: number;
  autoplayVideoCount: number;
  autoCarouselCount: number;
  persistentMotionCount: number;
  flashHazardCount: number;
}

export interface AuditArtifacts {
  reportJson?: string;
  reportMd?: string;
  motionMap?: string;
}

export interface AuditReport {
  tool: 'motioncheck';
  version: string;
  timestamp: string;
  url: string;
  finalUrl: string;
  title: string;
  viewport: ViewportSize;
  summary: AuditSummary;
  issues: MotionIssue[];
  artifacts?: AuditArtifacts;
}
