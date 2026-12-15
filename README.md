# motioncheck

[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)
[![Powered by Playwright](https://img.shields.io/badge/powered%20by-Playwright-45ba4b.svg)](https://playwright.dev/)

**Open-source TypeScript CLI and reusable GitHub Action powered by Playwright that audits live webpages for vestibular and seizure-safety accessibility (WCAG 2.3.3, WCAG 2.2.2, WCAG 2.3.1) and generates an annotated visual `motion-map.png`.**

---

## Visual Motion Map Showcase

`motioncheck` renders a non-destructive SVG overlay on top of the viewport screenshot with a top legend bar and color-coded annotations for every detected motion violation:

<table>
  <tr>
    <th>Broken Motion Fixture (4 Errors, 1 Warning)</th>
    <th>Accessible Motion Fixture (0 Errors, 0 Warnings)</th>
  </tr>
  <tr>
    <td><img src="docs/images/broken-motion.png" alt="Annotated motion-map.png showing UNREDUCED, AUTOPLAY, FLASH HAZARD, and MOTION overlays on broken-motion.html" /></td>
    <td><img src="docs/images/accessible-motion.png" alt="Clean passing motion-map.png on accessible-motion.html with 0 errors and 0 warnings" /></td>
  </tr>
</table>

---

## Quick Start

```bash
npx @sao-abk/motioncheck https://example.com --out ./motioncheck-report
```

Or install globally / as a dev dependency:

```bash
npm install -D @sao-abk/motioncheck
npx playwright install chromium
npx motioncheck https://example.com
```

### CLI Flags

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --out <dir>` | `./motioncheck-report` | Output directory for `report.json`, `report.md`, and `motion-map.png` |
| `--viewport <WxH>` | `1280x800` | Headless Chromium viewport dimensions |
| `--fail-on <level>` | `error` | Exit non-zero threshold: `error`, `warning`, or `none` |
| `--observe-ms <ms>` | `4000` | Pass 2 (`prefers-reduced-motion: reduce`) observation window in ms (`500`–`30000`) |
| `--skip-screenshot` | `false` | Skip generating `motion-map.png` |
| `--skip-flash` | `false` | Skip Pass 1 fast-burst flash hazard analysis |

### Programmatic API

```ts
import { runAudit } from '@sao-abk/motioncheck';

const report = await runAudit({
  url: 'https://example.com',
  outDir: './motioncheck-report',
  viewport: { width: 1280, height: 800 },
  observeMs: 4000,
  failOn: 'error',
});

console.log(report.summary);
```

---

## GitHub Action Usage

Use the reusable composite GitHub Action in pull request workflows to audit preview deployments, upload `report.json` / `report.md` / `motion-map.png` as workflow artifacts, and post a sticky PR summary comment (`<!-- motioncheck-report -->`):

```yaml
name: Motion Accessibility Audit

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  motioncheck:
    runs-on: ubuntu-latest
    steps:
      - uses: S-abk/motioncheck@v0.1.0
        with:
          url: https://preview.example.com
          fail-on: error
          viewport: 1280x800
          out-dir: motioncheck-report
          comment-on-pr: "true"
          upload-artifact: "true"
```

### Action Outputs

| Output | Description |
| --- | --- |
| `exit-code` | CLI exit code (`0` on pass, `1` on threshold failure) |
| `errors` | Number of error-level vestibular/seizure issues detected |
| `warnings` | Number of warning-level issues detected |
| `report-json` | Path to generated `report.json` |
| `report-md` | Path to generated `report.md` |
| `motion-map` | Path to generated `motion-map.png` |

---

## The 5 WCAG Checks

`motioncheck` executes a 2-pass headless Chromium inspection (`no-preference` followed by `reduce`) using pure-JS `pngjs` pixel analysis and document-wide DOM observation (no native binary dependencies):

| # | Issue Type | WCAG Criterion | Severity | Motion Map Overlay | What It Detects |
| ---: | --- | --- | --- | --- | --- |
| 1 | `unreduced-animation` | **WCAG 2.3.3** | `error` | Orange (`UNREDUCED`) | Visible infinite or long (`> 5s`) CSS/Web animations still running under `prefers-reduced-motion: reduce` |
| 2 | `autoplay-motion` | **WCAG 2.2.2** | `error` | Orange (`AUTOPLAY`) | Actively playing looping/long `<video>` elements and auto-advancing carousels/rotators (above or below the fold) lacking a visible pause/stop control |
| 3 | `persistent-motion` | **WCAG 2.3.3 / 2.2.2** | `error` | Red (`MOTION`) | JS/`requestAnimationFrame`/canvas pixel motion (`16×16` tiles changing across `>= 2` intervals, `>= 1,600px²`), deduplicated against flagged animations/autoplay regions |
| 4 | `flash-hazard` | **WCAG 2.3.1** | `error` | Magenta (`FLASH HAZARD`) | Large regions (`>= 12,000px²`) undergoing `>= 3` high-contrast WCAG relative luminance reversals (`\|ΔL\| >= 0.12`) within any 1,000ms window |
| 5 | `no-reduced-motion-css` | **WCAG 2.3.3** | `warning` | — | Pages with active motion/animations whose accessible stylesheets contain no `@media (prefers-reduced-motion)` rules |

---

## 12-Site Real-World Benchmark (v0.1.0)

Verified against 12 live websites spanning government/W3C gold-standard accessibility sites, before/after demos, and complex WebGL/documentation apps (`12/12` completed with **0 crashes** and **0 false positives**):

| Site | Category | Errors | Warnings | Breakdown by Issue Type | Exit Code |
| --- | --- | ---: | ---: | --- | ---: |
| `gov-uk` (`gov.uk`) | Gold-Standard | 0 | 0 | Clean (`prefers-reduced-motion` CSS detected) | `0` |
| `w3c-wai` (`w3.org/WAI/`) | Gold-Standard | 0 | 0 | Clean (static page, no false-positive CSS warning) | `0` |
| `uswds` (`designsystem.digital.gov`) | Gold-Standard | 0 | 0 | Clean (`prefers-reduced-motion` CSS detected) | `0` |
| `webaim` (`webaim.org`) | Gold-Standard | 0 | 0 | Clean (`prefers-reduced-motion` CSS detected) | `0` |
| `au-before` (`.../au/before.html`) | Before & After Demo | 0 | 0 | Clean *(live `before-carousel.js` has `setInterval` commented out upstream)* | `0` |
| `au-after` (`.../au/after.html`) | Before & After Demo | 0 | 0 | Clean | `0` |
| `bad-before` (`.../bad/before/home.html`) | Before & After Demo | 0 | 0 | Clean (non-motion demo errors only) | `0` |
| `bad-after` (`.../bad/after/home.html`) | Before & After Demo | 0 | 0 | Clean | `0` |
| `deque-mars` (`dequeuniversity.com/demo/mars/`) | Before & After Demo | 1\* | 1\* | `autoplay-motion` (`div#vertical-carousel`, 5s auto-rotator) + `no-reduced-motion-css` \*with `--observe-ms 6000` (`0/0` at default `4000ms`) | `1`\* |
| `wikipedia` (`en.wikipedia.org/.../Web_accessibility`) | Complex Real-World | 0 | 0 | Clean (`prefers-reduced-motion` CSS detected) | `0` |
| `mdn` (`developer.mozilla.org/.../Accessibility`) | Complex Real-World | 0 | 0 | Clean (`prefers-reduced-motion` CSS detected) | `0` |
| `lumistudio` (`s-abk.github.io/photobooth/`) | Complex Real-World | 0 | 0 | Clean (dual WebGL 3D canvases audited + `motion-map.png` rendered cleanly) | `0` |

---

## Part of the `@sao-abk` Accessibility Suite

| Tool | CLI | What It Audits |
| --- | --- | --- |
| [tabcheck](https://github.com/S-abk/tabcheck) | `npx @sao-abk/tabcheck` | Keyboard traps, focus indicators, tab order, skip links & accessible names (`focus-map.png`) |
| [reflowcheck](https://github.com/S-abk/reflowcheck) | `npx @sao-abk/reflowcheck` | 320px low-vision reflow, WCAG 1.4.12 text spacing, overlap & locked zoom (`reflow-map.png`) |
| **[motioncheck](https://github.com/S-abk/motioncheck) (this tool)** | **`npx @sao-abk/motioncheck`** | **Unreduced animations, autoplay carousels/video & flash hazards (`motion-map.png`)** |

---

## License

MIT © 2026 [S-abk](https://github.com/S-abk)
