import { PNG } from 'pngjs';
import type { FlashRegion, MotionRegion } from '../types.js';

const SRGB_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Compute WCAG 2.x relative luminance (0..1) from 8-bit sRGB channels.
 */
export function relativeLuminance(r: number, g: number, b: number): number {
  const rIdx = Math.max(0, Math.min(255, Math.round(r)));
  const gIdx = Math.max(0, Math.min(255, Math.round(g)));
  const bIdx = Math.max(0, Math.min(255, Math.round(b)));
  return (
    0.2126 * SRGB_TO_LINEAR[rIdx] +
    0.7152 * SRGB_TO_LINEAR[gIdx] +
    0.0722 * SRGB_TO_LINEAR[bIdx]
  );
}

const NEIGHBORS_8: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

const MIN_MOTION_AREA_PX = 1600;
const MIN_MOTION_INTERVALS = 2;
const PIXEL_DIFF_THRESHOLD = 12;
const TILE_MEAN_DIFF_THRESHOLD = 6;
const TILE_CHANGED_RATIO_THRESHOLD = 0.08;

/**
 * Compare consecutive viewport PNG buffers captured under reduced motion,
 * mark tiles showing meaningful pixel deltas across >= 2 intervals, and merge
 * adjacent tiles into bounding boxes (ignoring tiny noise < 1,600px^2).
 */
export function detectPersistentMotionRegions(
  frames: Buffer[],
  tileSize = 16,
): MotionRegion[] {
  if (frames.length < 3 || tileSize <= 0) {
    return [];
  }

  const decoded = frames.map((buf) => PNG.sync.read(buf));
  const width = Math.min(...decoded.map((p) => p.width));
  const height = Math.min(...decoded.map((p) => p.height));
  if (width <= 0 || height <= 0) {
    return [];
  }

  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const numTiles = cols * rows;
  const totalIntervals = decoded.length - 1;

  const activeIntervals = new Uint16Array(numTiles);
  const deltaSum = new Float64Array(numTiles);

  for (let k = 0; k < totalIntervals; k++) {
    const imgA = decoded[k];
    const imgB = decoded[k + 1];
    const dataA = imgA.data;
    const dataB = imgB.data;
    const wA = imgA.width;
    const wB = imgB.width;

    for (let ty = 0; ty < rows; ty++) {
      const y0 = ty * tileSize;
      const y1 = Math.min(y0 + tileSize, height);

      for (let tx = 0; tx < cols; tx++) {
        const x0 = tx * tileSize;
        const x1 = Math.min(x0 + tileSize, width);

        let tileDiff = 0;
        let changedPixels = 0;
        const pixelCount = (x1 - x0) * (y1 - y0);

        for (let y = y0; y < y1; y++) {
          let offA = (y * wA + x0) * 4;
          let offB = (y * wB + x0) * 4;
          for (let x = x0; x < x1; x++) {
            const diff =
              (Math.abs(dataA[offA] - dataB[offB]) +
                Math.abs(dataA[offA + 1] - dataB[offB + 1]) +
                Math.abs(dataA[offA + 2] - dataB[offB + 2])) /
              3;
            tileDiff += diff;
            if (diff >= PIXEL_DIFF_THRESHOLD) {
              changedPixels++;
            }
            offA += 4;
            offB += 4;
          }
        }

        const meanDiff = tileDiff / pixelCount;
        const changedRatio = changedPixels / pixelCount;

        if (
          meanDiff >= TILE_MEAN_DIFF_THRESHOLD ||
          changedRatio >= TILE_CHANGED_RATIO_THRESHOLD
        ) {
          const idx = ty * cols + tx;
          activeIntervals[idx]++;
          deltaSum[idx] += meanDiff;
        }
      }
    }
  }

  const visited = new Uint8Array(numTiles);
  const regions: MotionRegion[] = [];

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const startIdx = ty * cols + tx;
      if (visited[startIdx] || activeIntervals[startIdx] < MIN_MOTION_INTERVALS) {
        continue;
      }

      const queue: Array<[number, number]> = [[tx, ty]];
      visited[startIdx] = 1;

      let minTx = tx;
      let maxTx = tx;
      let minTy = ty;
      let maxTy = ty;
      let tileCount = 0;
      let maxTileIntervals = 0;
      let totalIntensity = 0;

      while (queue.length > 0) {
        const [cx, cy] = queue.shift()!;
        const cIdx = cy * cols + cx;

        tileCount++;
        if (cx < minTx) minTx = cx;
        if (cx > maxTx) maxTx = cx;
        if (cy < minTy) minTy = cy;
        if (cy > maxTy) maxTy = cy;

        const cIntervals = activeIntervals[cIdx];
        if (cIntervals > maxTileIntervals) {
          maxTileIntervals = cIntervals;
        }
        totalIntensity += deltaSum[cIdx] / Math.max(1, cIntervals);

        for (const [dx, dy] of NEIGHBORS_8) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
          const nIdx = ny * cols + nx;
          if (visited[nIdx] || activeIntervals[nIdx] < MIN_MOTION_INTERVALS) {
            continue;
          }
          visited[nIdx] = 1;
          queue.push([nx, ny]);
        }
      }

      const x = minTx * tileSize;
      const y = minTy * tileSize;
      const boxWidth = Math.min(width, (maxTx + 1) * tileSize) - x;
      const boxHeight = Math.min(height, (maxTy + 1) * tileSize) - y;
      const area = boxWidth * boxHeight;

      if (area < MIN_MOTION_AREA_PX) {
        continue;
      }

      regions.push({
        box: { x, y, width: boxWidth, height: boxHeight },
        area,
        tileCount,
        activeIntervals: maxTileIntervals,
        totalIntervals,
        intensity: Number((totalIntensity / tileCount / 255).toFixed(4)),
      });
    }
  }

  return regions.sort((a, b) => b.area - a.area);
}

const MIN_FLASH_AREA_PX = 12000;
const MIN_LUMINANCE_DELTA = 0.12;
const MIN_REVERSALS_IN_WINDOW = 3;
const FLASH_WINDOW_MS = 1000;

/**
 * Compute per-tile WCAG relative luminance across fast-burst frames and flag
 * merged regions (>= 12,000px^2) undergoing >= 3 high-contrast luminance
 * reversals (|ΔL| >= 0.12) within any 1,000ms window.
 */
export function detectFlashHazards(
  frames: Buffer[],
  timestampsMs: number[],
  tileSize = 32,
): FlashRegion[] {
  if (
    frames.length < 4 ||
    frames.length !== timestampsMs.length ||
    tileSize <= 0
  ) {
    return [];
  }

  const decoded = frames.map((buf) => PNG.sync.read(buf));
  const width = Math.min(...decoded.map((p) => p.width));
  const height = Math.min(...decoded.map((p) => p.height));
  if (width <= 0 || height <= 0) {
    return [];
  }

  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const numTiles = cols * rows;
  const frameCount = decoded.length;

  // Compute average relative luminance for each tile in each frame
  const tileLum = new Float64Array(frameCount * numTiles);

  for (let f = 0; f < frameCount; f++) {
    const img = decoded[f];
    const data = img.data;
    const imgW = img.width;
    const frameOffset = f * numTiles;

    for (let ty = 0; ty < rows; ty++) {
      const y0 = ty * tileSize;
      const y1 = Math.min(y0 + tileSize, height);

      for (let tx = 0; tx < cols; tx++) {
        const x0 = tx * tileSize;
        const x1 = Math.min(x0 + tileSize, width);
        const pixelCount = (x1 - x0) * (y1 - y0);

        let lumSum = 0;
        for (let y = y0; y < y1; y++) {
          let off = (y * imgW + x0) * 4;
          for (let x = x0; x < x1; x++) {
            lumSum +=
              0.2126 * SRGB_TO_LINEAR[data[off]] +
              0.7152 * SRGB_TO_LINEAR[data[off + 1]] +
              0.0722 * SRGB_TO_LINEAR[data[off + 2]];
            off += 4;
          }
        }

        tileLum[frameOffset + ty * cols + tx] = lumSum / pixelCount;
      }
    }
  }

  const tileMaxReversals = new Uint16Array(numTiles);
  const tileMaxDelta = new Float64Array(numTiles);
  const tileWindowMs = new Float64Array(numTiles);

  for (let idx = 0; idx < numTiles; idx++) {
    let anchorL = tileLum[idx];
    let lastDir = 0; // 1 = brightening, -1 = darkening
    let maxDelta = 0;
    const reversalTimes: number[] = [];

    for (let f = 1; f < frameCount; f++) {
      const currL = tileLum[f * numTiles + idx];
      const delta = currL - anchorL;
      const absDelta = Math.abs(delta);

      if (absDelta >= MIN_LUMINANCE_DELTA) {
        const dir = delta > 0 ? 1 : -1;
        if (absDelta > maxDelta) {
          maxDelta = absDelta;
        }
        if (lastDir !== 0 && dir !== lastDir) {
          reversalTimes.push(timestampsMs[f]);
        }
        lastDir = dir;
        anchorL = currL;
      } else if (
        (lastDir === 1 && currL > anchorL) ||
        (lastDir === -1 && currL < anchorL)
      ) {
        anchorL = currL;
      }
    }

    if (reversalTimes.length < MIN_REVERSALS_IN_WINDOW) {
      continue;
    }

    // Sliding 1,000ms window to find peak reversals per second
    let bestCount = 0;
    let bestWindow = 0;
    let left = 0;

    for (let right = 0; right < reversalTimes.length; right++) {
      while (reversalTimes[right] - reversalTimes[left] > FLASH_WINDOW_MS) {
        left++;
      }
      const count = right - left + 1;
      if (count > bestCount) {
        bestCount = count;
        bestWindow = reversalTimes[right] - reversalTimes[left];
      }
    }

    if (bestCount >= MIN_REVERSALS_IN_WINDOW) {
      tileMaxReversals[idx] = bestCount;
      tileMaxDelta[idx] = maxDelta;
      tileWindowMs[idx] = bestWindow;
    }
  }

  const visited = new Uint8Array(numTiles);
  const regions: FlashRegion[] = [];

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const startIdx = ty * cols + tx;
      if (visited[startIdx] || tileMaxReversals[startIdx] < MIN_REVERSALS_IN_WINDOW) {
        continue;
      }

      const queue: Array<[number, number]> = [[tx, ty]];
      visited[startIdx] = 1;

      let minTx = tx;
      let maxTx = tx;
      let minTy = ty;
      let maxTy = ty;
      let tileCount = 0;
      let maxReversals = 0;
      let maxDelta = 0;
      let windowMs = 0;

      while (queue.length > 0) {
        const [cx, cy] = queue.shift()!;
        const cIdx = cy * cols + cx;

        tileCount++;
        if (cx < minTx) minTx = cx;
        if (cx > maxTx) maxTx = cx;
        if (cy < minTy) minTy = cy;
        if (cy > maxTy) maxTy = cy;

        if (tileMaxReversals[cIdx] > maxReversals) {
          maxReversals = tileMaxReversals[cIdx];
          windowMs = tileWindowMs[cIdx];
        }
        if (tileMaxDelta[cIdx] > maxDelta) {
          maxDelta = tileMaxDelta[cIdx];
        }

        for (const [dx, dy] of NEIGHBORS_8) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
          const nIdx = ny * cols + nx;
          if (visited[nIdx] || tileMaxReversals[nIdx] < MIN_REVERSALS_IN_WINDOW) {
            continue;
          }
          visited[nIdx] = 1;
          queue.push([nx, ny]);
        }
      }

      const x = minTx * tileSize;
      const y = minTy * tileSize;
      const boxWidth = Math.min(width, (maxTx + 1) * tileSize) - x;
      const boxHeight = Math.min(height, (maxTy + 1) * tileSize) - y;
      const area = boxWidth * boxHeight;

      if (area < MIN_FLASH_AREA_PX) {
        continue;
      }

      regions.push({
        box: { x, y, width: boxWidth, height: boxHeight },
        area,
        tileCount,
        maxReversalsPerSecond: maxReversals,
        maxLuminanceDelta: Number(maxDelta.toFixed(3)),
        windowMs: Math.round(windowMs),
      });
    }
  }

  return regions.sort((a, b) => b.area - a.area);
}
