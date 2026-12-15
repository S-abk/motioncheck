#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';
import {
  DEFAULT_OBSERVE_MS,
  DEFAULT_VIEWPORT,
  VERSION,
  evaluateExitCode,
  formatTerminalSummary,
  runAudit,
} from './index.js';
import type { FailOnLevel, ViewportSize } from './types.js';

function parseViewport(value: string): ViewportSize {
  const match = /^(\d+)x(\d+)$/i.exec(value.trim());
  if (!match) {
    throw new InvalidArgumentError(
      'Viewport must be in <width>x<height> format (e.g., 1280x800).',
    );
  }
  const width = Number.parseInt(match[1], 10);
  const height = Number.parseInt(match[2], 10);
  if (width < 200 || height < 200 || width > 7680 || height > 4320) {
    throw new InvalidArgumentError(
      'Viewport dimensions must be between 200x200 and 7680x4320.',
    );
  }
  return { width, height };
}

function parseFailOn(value: string): FailOnLevel {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'error' || normalized === 'warning' || normalized === 'none') {
    return normalized;
  }
  throw new InvalidArgumentError(
    'Invalid --fail-on value. Expected one of: error, warning, none.',
  );
}

function parseObserveMs(value: string): number {
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 500 || parsed > 30000) {
    throw new InvalidArgumentError(
      'Invalid --observe-ms value. Expected an integer between 500 and 30000.',
    );
  }
  return parsed;
}

function resolveTargetUrl(input: string): string {
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(input)) {
    return input;
  }
  const absPath = path.resolve(input);
  if (fs.existsSync(absPath)) {
    return pathToFileURL(absPath).href;
  }
  return `https://${input}`;
}

const program = new Command();

program
  .name('motioncheck')
  .description(
    'Audit live webpages for vestibular and seizure-safety accessibility (WCAG 2.3.3, 2.2.2, 2.3.1) and generate an annotated Motion Map PNG.',
  )
  .version(VERSION)
  .argument('<url>', 'Target URL or local HTML file path to audit')
  .option(
    '-o, --out <dir>',
    'Output directory for report.json, report.md, and motion-map.png',
    './motioncheck-report',
  )
  .option(
    '--viewport <WxH>',
    'Browser viewport size (e.g., 1280x800)',
    parseViewport,
    DEFAULT_VIEWPORT,
  )
  .option(
    '--fail-on <level>',
    'Exit non-zero threshold: error | warning | none',
    parseFailOn,
    'error',
  )
  .option(
    '--observe-ms <ms>',
    'Pass 2 reduced-motion observation window in milliseconds (500-30000)',
    parseObserveMs,
    DEFAULT_OBSERVE_MS,
  )
  .option('--skip-screenshot', 'Skip generating motion-map.png', false)
  .option('--skip-flash', 'Skip Pass 1 flash hazard burst analysis', false)
  .action(
    async (
      target: string,
      opts: {
        out: string;
        viewport: ViewportSize;
        failOn: FailOnLevel;
        observeMs: number;
        skipScreenshot: boolean;
        skipFlash: boolean;
      },
    ) => {
      const url = resolveTargetUrl(target);
      try {
        const report = await runAudit({
          url,
          outDir: opts.out,
          viewport: opts.viewport,
          failOn: opts.failOn,
          observeMs: opts.observeMs,
          skipScreenshot: opts.skipScreenshot,
          skipFlash: opts.skipFlash,
        });

        process.stdout.write(formatTerminalSummary(report));
        const exitCode = evaluateExitCode(report.summary, opts.failOn);
        process.exitCode = exitCode;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`${pc.red('motioncheck error:')} ${message}\n`);
        process.exitCode = 2;
      }
    },
  );

program.parseAsync(process.argv);
