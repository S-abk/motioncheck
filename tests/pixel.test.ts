import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import {
  detectFlashHazards,
  detectPersistentMotionRegions,
  relativeLuminance,
} from '../src/auditor/pixel.js';

interface RectFill {
  x: number;
  y: number;
  width: number;
  height: number;
  r: number;
  g: number;
  b: number;
}

function makePng(
  width: number,
  height: number,
  bg: [number, number, number],
  rects: RectFill[] = [],
): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      png.data[idx] = bg[0];
      png.data[idx + 1] = bg[1];
      png.data[idx + 2] = bg[2];
      png.data[idx + 3] = 255;
    }
  }
  for (const rect of rects) {
    const xEnd = Math.min(width, rect.x + rect.width);
    const yEnd = Math.min(height, rect.y + rect.height);
    for (let y = Math.max(0, rect.y); y < yEnd; y++) {
      for (let x = Math.max(0, rect.x); x < xEnd; x++) {
        const idx = (y * width + x) * 4;
        png.data[idx] = rect.r;
        png.data[idx + 1] = rect.g;
        png.data[idx + 2] = rect.b;
        png.data[idx + 3] = 255;
      }
    }
  }
  return PNG.sync.write(png);
}

describe('pixel analysis', () => {
  it('computes WCAG relative luminance accurately', () => {
    expect(relativeLuminance(0, 0, 0)).toBeCloseTo(0, 5);
    expect(relativeLuminance(255, 255, 255)).toBeCloseTo(1, 5);
    expect(relativeLuminance(255, 0, 0)).toBeCloseTo(0.2126, 3);
  });

  describe('detectPersistentMotionRegions', () => {
    it('detects merged bounding boxes for tiles changing across >= 2 intervals', () => {
      const colors: Array<[number, number, number]> = [
        [20, 20, 20],
        [230, 40, 40],
        [40, 220, 80],
        [30, 80, 240],
      ];
      const frames = colors.map(([r, g, b]) =>
        makePng(256, 160, [240, 240, 240], [
          { x: 32, y: 32, width: 80, height: 48, r, g, b },
        ]),
      );

      const regions = detectPersistentMotionRegions(frames, 16);
      expect(regions).toHaveLength(1);
      expect(regions[0].box).toEqual({ x: 32, y: 32, width: 80, height: 48 });
      expect(regions[0].area).toBe(3840);
      expect(regions[0].activeIntervals).toBe(3);
    });

    it('ignores tiny cursor/caret blink regions under 1,600px^2', () => {
      // 16x32 region = 512px^2 (< 1600px^2)
      const frames = [0, 1, 2, 3].map((i) =>
        makePng(160, 160, [255, 255, 255], [
          {
            x: 16,
            y: 16,
            width: 16,
            height: 32,
            r: i % 2 === 0 ? 0 : 255,
            g: i % 2 === 0 ? 0 : 255,
            b: i % 2 === 0 ? 0 : 255,
          },
        ]),
      );

      const regions = detectPersistentMotionRegions(frames, 16);
      expect(regions).toHaveLength(0);
    });

    it('ignores one-time transitions that only change in a single interval', () => {
      const before = makePng(200, 200, [255, 255, 255], [
        { x: 32, y: 32, width: 80, height: 80, r: 0, g: 0, b: 0 },
      ]);
      const after = makePng(200, 200, [255, 255, 255], [
        { x: 32, y: 32, width: 80, height: 80, r: 220, g: 30, b: 30 },
      ]);

      const regions = detectPersistentMotionRegions([before, after, after, after], 16);
      expect(regions).toHaveLength(0);
    });
  });

  describe('detectFlashHazards', () => {
    it('flags large (>= 12,000px^2) regions with >= 3 high-contrast luminance reversals in 1,000ms', () => {
      // 160x128 = 20,480px^2 alternating black and white every 120ms
      const frames = Array.from({ length: 8 }, (_, i) => {
        const v = i % 2 === 0 ? 0 : 255;
        return makePng(320, 240, [128, 128, 128], [
          { x: 64, y: 32, width: 160, height: 128, r: v, g: v, b: v },
        ]);
      });
      const timestamps = frames.map((_, i) => i * 120);

      const hazards = detectFlashHazards(frames, timestamps, 32);
      expect(hazards).toHaveLength(1);
      expect(hazards[0].box).toEqual({ x: 64, y: 32, width: 160, height: 128 });
      expect(hazards[0].area).toBe(20480);
      expect(hazards[0].maxReversalsPerSecond).toBeGreaterThanOrEqual(3);
      expect(hazards[0].maxLuminanceDelta).toBeGreaterThanOrEqual(0.95);
    });

    it('ignores small flashing regions under 12,000px^2', () => {
      // 64x64 = 4,096px^2 (< 12,000px^2)
      const frames = Array.from({ length: 8 }, (_, i) => {
        const v = i % 2 === 0 ? 0 : 255;
        return makePng(256, 256, [128, 128, 128], [
          { x: 32, y: 32, width: 64, height: 64, r: v, g: v, b: v },
        ]);
      });
      const timestamps = frames.map((_, i) => i * 120);

      expect(detectFlashHazards(frames, timestamps, 32)).toHaveLength(0);
    });

    it('ignores low-contrast oscillations with |ΔL| < 0.12', () => {
      // RGB 115..130 has ΔL well under 0.12
      const frames = Array.from({ length: 8 }, (_, i) => {
        const v = i % 2 === 0 ? 115 : 130;
        return makePng(320, 240, [128, 128, 128], [
          { x: 32, y: 32, width: 192, height: 160, r: v, g: v, b: v },
        ]);
      });
      const timestamps = frames.map((_, i) => i * 120);

      expect(detectFlashHazards(frames, timestamps, 32)).toHaveLength(0);
    });

    it('ignores slow pulses with fewer than 3 reversals in any 1,000ms window', () => {
      // Reversals spaced 700ms apart -> at most 2 reversals inside any 1,000ms window
      const frames = Array.from({ length: 6 }, (_, i) => {
        const v = i % 2 === 0 ? 0 : 255;
        return makePng(320, 240, [128, 128, 128], [
          { x: 32, y: 32, width: 192, height: 160, r: v, g: v, b: v },
        ]);
      });
      const timestamps = [0, 700, 1400, 2100, 2800, 3500];

      expect(detectFlashHazards(frames, timestamps, 32)).toHaveLength(0);
    });
  });
});
