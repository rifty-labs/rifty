import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #2328, trap chromium-startup-setenv: Chromium 148 (Playwright 1.60) adds FC_FONTATIONS to its env
// with threads running; on glibc 2.39 (ubuntu-24.04) that reallocs `environ` under a getenv →
// SIGSEGV at launch. Preset, its setenv swaps one pointer. Retire with Chromium ≥ 149 (Playwright ≥ 1.61).
const WORKFLOWS = '.github/workflows';

/** Launch no Chromium on Linux. Any other workflow presets: a browser behind a pnpm script leaves no word in the YAML. */
const NO_LINUX_CHROMIUM = new Set([
  'browser-floor.yml', // macos-14
  'flake-sentry.yml', // reads runs, files issues
  'netlify.yml', // builds, deploys, smokes by fetch
  'ready-push.yml', // gh only
  'release.yml', // builds, publishes
]);

/** A listed workflow that starts to: names ubuntu and Playwright/Chromium outside comments and a skipped download. */
function namesChromiumOnLinux(text: string): boolean {
  const code = text
    .split('\n')
    .filter((line) => !/^\s*#/u.test(line) && !/PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:/u.test(line))
    .map((line) => line.replace(/\s#.*$/u, ''))
    .join('\n');
  return /ubuntu/u.test(code) && /playwright|chromium/iu.test(code);
}

/** The workflow-level `env:` block: from `env:` at column 0 to the next top-level key. */
function workflowEnv(text: string): string {
  const start = text.search(/^env:/mu);
  if (start < 0) return '';
  const rest = text.slice(start + 'env:'.length);
  const end = rest.search(/^\S/mu);
  return end < 0 ? rest : rest.slice(0, end);
}

const workflows = readdirSync(WORKFLOWS)
  .filter((name) => /\.ya?ml$/u.test(name))
  .map((name) => ({ name, text: readFileSync(join(WORKFLOWS, name), 'utf8') }))
  .filter(({ name, text }) => !NO_LINUX_CHROMIUM.has(name) || namesChromiumOnLinux(text));

describe('Chromium start-up env preset (#2328)', () => {
  it.each(workflows.map(({ name, text }) => [name, text]))(
    "%s presets FC_FONTATIONS to Chromium's own value workflow-wide, no job overrides it",
    (_name, text) => {
      expect(workflowEnv(text)).toMatch(/^ {2}FC_FONTATIONS: '1'(\s|$)/mu);
      expect(text.match(/FC_FONTATIONS['"]?\s*:/gu)).toHaveLength(1);
    },
  );
});
