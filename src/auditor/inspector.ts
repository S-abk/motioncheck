import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import type {
  AutoMutatingContainerInfo,
  AutoplayVideoInfo,
  InspectionData,
  RunningAnimationInfo,
  ViewportSize,
} from '../types.js';
import { detectFlashHazards, detectPersistentMotionRegions } from './pixel.js';

export interface InspectOptions {
  url: string;
  viewport: ViewportSize;
  observeMs?: number;
  skipFlash?: boolean;
  timeoutMs?: number;
  browser?: Browser;
}

const DEFAULT_TIMEOUT_MS = 30000;
// Non-uniform ~80-90ms offsets across ~1.0s break periodic Nyquist aliasing against 4-8Hz strobes
const PASS1_BURST_OFFSETS_MS = [
  0, 75, 165, 240, 330, 410, 495, 575, 665, 745, 835, 920, 1010,
] as const;
const PASS2_SETTLE_MS = 400;
export const DEFAULT_OBSERVE_MS = 4000;
const PASS2_FRAME_FRACTIONS = [0, 0.1, 0.2, 0.4, 0.7, 1.0] as const;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function navigateResilient(
  page: Page,
  url: string,
  timeoutMs: number,
): Promise<void> {
  await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: timeoutMs,
  });

  // Best-effort wait for load event without failing on hanging third-party resources
  await page
    .waitForLoadState('load', { timeout: Math.min(5000, timeoutMs) })
    .catch(() => undefined);
}

async function captureViewportPng(
  page: Page,
  cdp: CDPSession | null,
): Promise<Buffer | null> {
  if (cdp) {
    try {
      const result = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        optimizeForSpeed: true,
      });
      if (result?.data) {
        return Buffer.from(result.data, 'base64');
      }
    } catch {
      // Fallback to Playwright screenshot below
    }
  }

  try {
    return await page.screenshot({
      type: 'png',
      animations: 'allow',
      timeout: 8000,
    });
  } catch {
    try {
      return await page.screenshot({
        type: 'png',
        animations: 'allow',
        timeout: 15000,
      });
    } catch {
      return null;
    }
  }
}

async function openContext(
  browser: Browser,
  viewport: ViewportSize,
  reducedMotion: 'no-preference' | 'reduce',
): Promise<{ context: BrowserContext; page: Page; cdp: CDPSession | null }> {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    reducedMotion,
    bypassCSP: true,
  });
  const page = await context.newPage();
  let cdp: CDPSession | null = null;
  try {
    cdp = await context.newCDPSession(page);
  } catch {
    cdp = null;
  }
  return { context, page, cdp };
}

export async function inspectPage(
  options: InspectOptions,
): Promise<InspectionData> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ownsBrowser = !options.browser;
  const browser = options.browser ?? (await chromium.launch({ headless: true }));

  try {
    // ------------------------------------------------------------------
    // Pass 1: Default Motion (reducedMotion: 'no-preference')
    // ------------------------------------------------------------------
    const pass1 = await openContext(browser, options.viewport, 'no-preference');
    let hasReducedMotionCss = false;
    let defaultAnimationCount = 0;
    let flashRegions: InspectionData['flashRegions'] = [];

    try {
      await navigateResilient(pass1.page, options.url, timeoutMs);
      await sleep(150);

      const pass1Dom = await pass1.page.evaluate(() => {
        const matchesReducedMotion = (text: string | undefined | null): boolean =>
          Boolean(text && /prefers-reduced-motion/i.test(text));

        const checkRules = (rules: CSSRuleList | undefined): boolean => {
          if (!rules) return false;
          for (const rule of Array.from(rules)) {
            if (
              'media' in rule &&
              matchesReducedMotion((rule as CSSMediaRule).media?.mediaText)
            ) {
              return true;
            }
            if (
              'conditionText' in rule &&
              matchesReducedMotion((rule as CSSConditionRule).conditionText)
            ) {
              return true;
            }
            if ('cssRules' in rule) {
              try {
                if (checkRules((rule as CSSGroupingRule).cssRules)) {
                  return true;
                }
              } catch {
                // Ignore cross-origin nested rules
              }
            }
            if ('styleSheet' in rule && (rule as CSSImportRule).styleSheet) {
              try {
                if (checkRules((rule as CSSImportRule).styleSheet?.cssRules)) {
                  return true;
                }
              } catch {
                // Ignore cross-origin @import
              }
            }
          }
          return false;
        };

        let foundReducedMotionCss = false;
        for (const sheet of Array.from(document.styleSheets)) {
          try {
            if (checkRules(sheet.cssRules)) {
              foundReducedMotionCss = true;
              break;
            }
          } catch {
            // Cross-origin stylesheet cannot be read via CSSOM
          }
        }

        const getAllAnimations = document.getAnimations.bind(document) as (
          options?: { subtree?: boolean },
        ) => Animation[];
        const animations = getAllAnimations({ subtree: true });
        const activeAnimations = animations.filter(
          (anim) => anim.playState === 'running',
        ).length;

        return {
          hasReducedMotionCss: foundReducedMotionCss,
          defaultAnimationCount: activeAnimations,
        };
      });

      hasReducedMotionCss = pass1Dom.hasReducedMotionCss;
      defaultAnimationCount = pass1Dom.defaultAnimationCount;

      if (!options.skipFlash) {
        const burstFrames: Buffer[] = [];
        const timestampsMs: number[] = [];
        const burstStart = Date.now();

        for (let i = 0; i < PASS1_BURST_OFFSETS_MS.length; i++) {
          const targetElapsed = PASS1_BURST_OFFSETS_MS[i];
          const waitNeeded = targetElapsed - (Date.now() - burstStart);
          if (i > 0 && waitNeeded > 0) {
            await sleep(waitNeeded);
          }
          const captureTime = Date.now() - burstStart;
          const frame = await captureViewportPng(pass1.page, pass1.cdp);
          if (frame) {
            burstFrames.push(frame);
            timestampsMs.push(captureTime);
          }
        }

        if (burstFrames.length >= 4) {
          flashRegions = detectFlashHazards(burstFrames, timestampsMs);
        }
      }
    } finally {
      await pass1.page.close().catch(() => undefined);
      await pass1.context.close().catch(() => undefined);
    }

    // ------------------------------------------------------------------
    // Pass 2: Reduced Motion (reducedMotion: 'reduce')
    // ------------------------------------------------------------------
    const observeMs = Math.max(500, options.observeMs ?? DEFAULT_OBSERVE_MS);
    const pass2 = await openContext(browser, options.viewport, 'reduce');
    let finalUrl = options.url;
    let title = '';
    let runningAnimations: RunningAnimationInfo[] = [];
    let autoplayVideos: AutoplayVideoInfo[] = [];
    let autoMutatingContainers: AutoMutatingContainerInfo[] = [];
    let persistentMotionRegions: InspectionData['persistentMotionRegions'] = [];
    let baseScreenshot: Buffer | null = null;
    let screenshotFailed = false;

    try {
      await navigateResilient(pass2.page, options.url, timeoutMs);
      await sleep(PASS2_SETTLE_MS);

      finalUrl = pass2.page.url();
      title = await pass2.page.title().catch(() => '');

      // Start lightweight document-wide MutationObserver (above & below fold)
      // before the Pass 2 observation window begins.
      await pass2.page.evaluate(() => {
        const w = window as unknown as {
          __motioncheckObserver?: MutationObserver;
          __motioncheckRecords?: Array<{
            target: Element;
            attributeName: string;
            timestamp: number;
          }>;
        };

        w.__motioncheckRecords = [];
        if (!document.body) return;

        const observer = new MutationObserver((mutations) => {
          const now = performance.now();
          const records = w.__motioncheckRecords;
          if (!records || records.length >= 2000) return;

          for (const m of mutations) {
            if (m.type !== 'attributes' || !(m.target instanceof Element)) {
              continue;
            }
            const tag = m.target.tagName;
            if (
              tag === 'SCRIPT' ||
              tag === 'STYLE' ||
              tag === 'LINK' ||
              tag === 'META' ||
              tag === 'HTML' ||
              tag === 'HEAD' ||
              tag === 'BODY'
            ) {
              continue;
            }
            records.push({
              target: m.target,
              attributeName: m.attributeName || 'style',
              timestamp: now,
            });
          }
        });

        observer.observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
        });
        w.__motioncheckObserver = observer;
      });

      const pass2Dom = await pass2.page.evaluate(() => {
        const buildSelector = (el: Element): string => {
          const tag = el.tagName.toLowerCase();
          if (el.id) {
            return `${tag}#${el.id}`;
          }
          const classes = Array.from(el.classList)
            .filter((c) => c.trim().length > 0)
            .slice(0, 3);
          if (classes.length > 0) {
            return `${tag}.${classes.join('.')}`;
          }
          const parent = el.parentElement;
          if (!parent) return tag;
          const siblings = Array.from(parent.children).filter(
            (child) => child.tagName === el.tagName,
          );
          const idx = siblings.indexOf(el) + 1;
          return siblings.length > 1
            ? `${parent.tagName.toLowerCase()} > ${tag}:nth-of-type(${idx})`
            : `${parent.tagName.toLowerCase()} > ${tag}`;
        };

        const isVisibleElement = (el: Element): { visible: boolean; rect: DOMRect } => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 1 || rect.height <= 1) {
            return { visible: false, rect };
          }
          if (
            el.classList.contains('sr-only') ||
            el.classList.contains('visually-hidden') ||
            el.getAttribute('aria-hidden') === 'true' && rect.width <= 2 && rect.height <= 2
          ) {
            return { visible: false, rect };
          }
          const style = window.getComputedStyle(el);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.visibility === 'collapse' ||
            Number.parseFloat(style.opacity || '1') <= 0
          ) {
            return { visible: false, rect };
          }
          if (
            style.clip === 'rect(0px, 0px, 0px, 0px)' ||
            style.clip === 'rect(1px, 1px, 1px, 1px)' ||
            style.clipPath === 'inset(50%)'
          ) {
            return { visible: false, rect };
          }
          // Off-screen screen-reader hiding technique
          if (rect.right < -500 || rect.bottom < -500 || rect.left > 10000) {
            return { visible: false, rect };
          }
          return { visible: true, rect };
        };

        const animResults: RunningAnimationInfo[] = [];
        const getAllAnimations = document.getAnimations.bind(document) as (
          options?: { subtree?: boolean },
        ) => Animation[];
        for (const anim of getAllAnimations({ subtree: true })) {
          if (anim.playState !== 'running') continue;
          const effect = anim.effect as KeyframeEffect | null;
          const target = effect?.target;
          if (!target || !(target instanceof Element)) continue;

          const { visible, rect } = isVisibleElement(target);
          if (!visible) continue;

          const computed = effect.getComputedTiming();
          const rawIterations = computed.iterations ?? 1;
          const rawActiveDuration = computed.activeDuration;
          const rawDuration =
            typeof computed.duration === 'number' ? computed.duration : 0;

          const isInfinite =
            rawIterations === Infinity || rawActiveDuration === Infinity;
          const numericDuration =
            typeof rawActiveDuration === 'number' &&
            Number.isFinite(rawActiveDuration)
              ? rawActiveDuration
              : rawDuration;

          if (!isInfinite && numericDuration <= 5000) {
            continue;
          }

          let type: RunningAnimationInfo['type'] = 'web-animation';
          let animationName = anim.id || 'web-animation';

          if ('animationName' in anim && typeof (anim as CSSAnimation).animationName === 'string') {
            type = 'css-animation';
            animationName = (anim as CSSAnimation).animationName || 'css-animation';
          } else if (
            'transitionProperty' in anim &&
            typeof (anim as CSSTransition).transitionProperty === 'string'
          ) {
            type = 'css-transition';
            animationName =
              (anim as CSSTransition).transitionProperty || 'css-transition';
          }

          animResults.push({
            selector: buildSelector(target),
            animationName,
            type,
            durationMs: isInfinite ? 'infinite' : Math.round(numericDuration),
            iterations: rawIterations === Infinity ? 'infinite' : rawIterations,
            playState: anim.playState,
            box: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          });
        }

        const videoResults: AutoplayVideoInfo[] = [];
        for (const video of Array.from(document.querySelectorAll('video'))) {
          const { visible, rect } = isVisibleElement(video);
          if (!visible) continue;

          const activelyPlaying =
            !video.paused && !video.ended && video.readyState >= 2;
          if (!activelyPlaying) continue;

          const isLongOrLooping =
            video.loop ||
            video.duration === Infinity ||
            (Number.isFinite(video.duration) && video.duration > 5);
          if (!isLongOrLooping) continue;

          videoResults.push({
            selector: buildSelector(video),
            src: video.currentSrc || video.src || '',
            loop: video.loop,
            autoplay: video.autoplay,
            muted: video.muted,
            durationSec: Number.isFinite(video.duration) ? video.duration : null,
            box: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          });
        }

        return {
          runningAnimations: animResults,
          autoplayVideos: videoResults,
        };
      });

      runningAnimations = pass2Dom.runningAnimations;
      autoplayVideos = pass2Dom.autoplayVideos;

      const reducedFrames: Buffer[] = [];
      const captureStart = Date.now();
      const frameOffsetsMs = PASS2_FRAME_FRACTIONS.map((fraction) =>
        Math.round(fraction * observeMs),
      );

      for (let i = 0; i < frameOffsetsMs.length; i++) {
        const targetElapsed = frameOffsetsMs[i];
        const waitNeeded = targetElapsed - (Date.now() - captureStart);
        if (i > 0 && waitNeeded > 0) {
          await sleep(waitNeeded);
        }
        const frame = await captureViewportPng(pass2.page, pass2.cdp);
        if (frame) {
          reducedFrames.push(frame);
        }
      }

      // Disconnect MutationObserver and analyze auto-mutating slide/carousel containers
      autoMutatingContainers = await pass2.page
        .evaluate(() => {
          const w = window as unknown as {
            __motioncheckObserver?: MutationObserver;
            __motioncheckRecords?: Array<{
              target: Element;
              attributeName: string;
              timestamp: number;
            }>;
          };
          w.__motioncheckObserver?.disconnect();
          const records = w.__motioncheckRecords ?? [];
          w.__motioncheckRecords = [];

          if (records.length === 0) return [];

          const CAROUSEL_HINT_RE =
            /carousel|slider|slideshow|slides|swiper|slick|splide|glide|flickity|rotator|marquee|ticker/i;
          const PAUSE_CONTROL_RE = /\b(pause|stop|play)\b/i;

          const buildSelector = (el: Element): string => {
            const tag = el.tagName.toLowerCase();
            if (el.id) return `${tag}#${el.id}`;
            const classes = Array.from(el.classList)
              .filter((c) => c.trim().length > 0)
              .slice(0, 3);
            if (classes.length > 0) return `${tag}.${classes.join('.')}`;
            const parent = el.parentElement;
            if (!parent) return tag;
            const siblings = Array.from(parent.children).filter(
              (child) => child.tagName === el.tagName,
            );
            const idx = siblings.indexOf(el) + 1;
            return siblings.length > 1
              ? `${parent.tagName.toLowerCase()} > ${tag}:nth-of-type(${idx})`
              : `${parent.tagName.toLowerCase()} > ${tag}`;
          };

          const matchesCarouselHint = (el: Element): boolean => {
            const roleDesc = el.getAttribute('aria-roledescription') || '';
            const id = el.id || '';
            const cls = typeof el.className === 'string' ? el.className : '';
            return CAROUSEL_HINT_RE.test(`${id} ${cls} ${roleDesc}`);
          };

          const isVisibleBox = (el: Element): { ok: boolean; rect: DOMRect } => {
            const rect = el.getBoundingClientRect();
            if (rect.width < 100 || rect.height < 40) {
              return { ok: false, rect };
            }
            const style = window.getComputedStyle(el);
            if (
              style.display === 'none' ||
              style.visibility === 'hidden' ||
              style.visibility === 'collapse' ||
              Number.parseFloat(style.opacity || '1') <= 0
            ) {
              return { ok: false, rect };
            }
            return { ok: true, rect };
          };

          const hasVisiblePauseControl = (container: Element): boolean => {
            const scopes: Element[] = [container];
            if (
              container.parentElement &&
              container.parentElement !== document.body &&
              matchesCarouselHint(container.parentElement)
            ) {
              scopes.push(container.parentElement);
            }

            for (const scope of scopes) {
              const controls = scope.querySelectorAll(
                'button, [role="button"], a, input[type="button"], input[type="submit"], summary',
              );
              for (const ctrl of Array.from(controls)) {
                const style = window.getComputedStyle(ctrl);
                if (
                  style.display === 'none' ||
                  style.visibility === 'hidden' ||
                  Number.parseFloat(style.opacity || '1') <= 0
                ) {
                  continue;
                }
                const r = ctrl.getBoundingClientRect();
                if (r.width <= 1 || r.height <= 1) continue;

                const imgAlt = Array.from(ctrl.querySelectorAll('img'))
                  .map((img) => img.getAttribute('alt') || '')
                  .join(' ');
                const svgLabel = Array.from(ctrl.querySelectorAll('svg'))
                  .map(
                    (svg) =>
                      svg.getAttribute('aria-label') ||
                      svg.querySelector('title')?.textContent ||
                      '',
                  )
                  .join(' ');
                const label = [
                  ctrl.textContent || '',
                  ctrl.getAttribute('aria-label') || '',
                  ctrl.getAttribute('title') || '',
                  (ctrl as HTMLInputElement).value || '',
                  imgAlt,
                  svgLabel,
                ].join(' ');

                if (PAUSE_CONTROL_RE.test(label)) {
                  return true;
                }
              }
            }
            return false;
          };

          const resolveContainer = (el: Element): Element | null => {
            // Skip aria-live status regions / clocks / timers
            if (
              el.closest(
                '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="timer"], [role="progressbar"], [role="marquee"]',
              )
            ) {
              return null;
            }

            // Prefer the outermost matching carousel/slider ancestor within 5 hops
            let curr: Element | null = el;
            let carouselAncestor: Element | null = null;
            for (let depth = 0; depth < 5 && curr && curr !== document.body; depth++) {
              if (matchesCarouselHint(curr)) {
                carouselAncestor = curr;
              }
              curr = curr.parentElement;
            }
            if (carouselAncestor) {
              return carouselAncestor;
            }

            // Otherwise, if element is one of multiple sibling items, group by parent
            const parent = el.parentElement;
            if (
              parent &&
              parent !== document.body &&
              parent !== document.documentElement &&
              parent.children.length >= 2
            ) {
              const sameTagCount = Array.from(parent.children).filter(
                (child) => child.tagName === el.tagName,
              ).length;
              if (sameTagCount >= 2) {
                return parent;
              }
            }

            return el;
          };

          const grouped = new Map<
            Element,
            {
              targets: Set<Element>;
              attributes: Set<string>;
              timestamps: number[];
              isCarouselHint: boolean;
            }
          >();

          for (const rec of records) {
            if (!rec.target.isConnected) continue;
            const container = resolveContainer(rec.target);
            if (!container || !container.isConnected) continue;

            // Ignore mutations on tiny elements when the container itself is not a carousel
            const targetRect = rec.target.getBoundingClientRect();
            const isCarousel = matchesCarouselHint(container);
            if (!isCarousel && (targetRect.width < 100 || targetRect.height < 40)) {
              continue;
            }

            let entry = grouped.get(container);
            if (!entry) {
              entry = {
                targets: new Set<Element>(),
                attributes: new Set<string>(),
                timestamps: [],
                isCarouselHint: isCarousel,
              };
              grouped.set(container, entry);
            }
            entry.targets.add(rec.target);
            entry.attributes.add(rec.attributeName);
            entry.timestamps.push(rec.timestamp);
          }

          const results: AutoMutatingContainerInfo[] = [];

          for (const [container, entry] of grouped.entries()) {
            const { ok, rect } = isVisibleBox(container);
            if (!ok) continue;

            if (hasVisiblePauseControl(container)) {
              continue;
            }

            const sortedTs = entry.timestamps.sort((a, b) => a - b);
            let burstCount = 1;
            let lastBurstTs = sortedTs[0];
            for (let i = 1; i < sortedTs.length; i++) {
              if (sortedTs[i] - lastBurstTs >= 250) {
                burstCount++;
                lastBurstTs = sortedTs[i];
              }
            }
            const spanMs = sortedTs[sortedTs.length - 1] - sortedTs[0];

            // Qualifying patterns:
            // 1. Swapping >= 2 distinct child elements across >= 2 bursts (generic auto-carousel)
            const genericSlideSwap =
              entry.targets.size >= 2 && burstCount >= 2;
            // 2. Carousel/slider container swapping >= 2 slide elements OR animating slides over time
            const semanticCarouselMotion =
              entry.isCarouselHint &&
              (entry.targets.size >= 2 ||
                burstCount >= 2 ||
                (sortedTs.length >= 4 && spanMs >= 150));

            if (!genericSlideSwap && !semanticCarouselMotion) {
              continue;
            }

            const belowFold =
              rect.top >= window.innerHeight || rect.bottom <= 0;

            results.push({
              selector: buildSelector(container),
              mutationCount: sortedTs.length,
              distinctTargets: entry.targets.size,
              burstCount,
              attributes: Array.from(entry.attributes),
              belowFold,
              box: {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
            });
          }

          return results;
        })
        .catch(() => []);

      if (reducedFrames.length > 0) {
        baseScreenshot = reducedFrames[0];
        if (reducedFrames.length >= 3) {
          persistentMotionRegions = detectPersistentMotionRegions(reducedFrames);
        }
      } else {
        screenshotFailed = true;
      }
    } finally {
      await pass2.page.close().catch(() => undefined);
      await pass2.context.close().catch(() => undefined);
    }

    return {
      url: options.url,
      finalUrl,
      title,
      viewport: options.viewport,
      hasReducedMotionCss,
      defaultAnimationCount,
      runningAnimations,
      autoplayVideos,
      autoMutatingContainers,
      persistentMotionRegions,
      flashRegions,
      baseScreenshot,
      screenshotFailed,
    };
  } finally {
    if (ownsBrowser) {
      await browser.close().catch(() => undefined);
    }
  }
}
