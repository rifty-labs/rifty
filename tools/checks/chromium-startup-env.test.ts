import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #2328, trap chromium-startup-setenv: Chromium 148 (Playwright 1.60) adds FC_FONTATIONS to its env
// with threads running; on glibc 2.39 (ubuntu-24.04) that reallocs `environ` under a getenv →
// SIGSEGV at launch. Preset, its setenv swaps one pointer. Retire with Chromium ≥ 149 (Playwright ≥ 1.61).
const WORKFLOWS = '.github/workflows';

/** Runs a Linux job and names Playwright/Chromium outside comments and a skipped download. */
function launchesChromiumOnLinux(text: string): boolean {
  const code = text
    .split('\n')
    .filter((line) => !/^\s*#/u.test(line) && !/PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:/u.test(line))
    .map((line) => line.replace(/\s#.*$/u, ''))
    .join('\n');
  return /runs-on:\s*ubuntu/u.test(code) && /playwright|chromium/iu.test(code);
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
  .filter((name) => name.endsWith('.yml'))
  .map((name) => ({ name, text: readFileSync(join(WORKFLOWS, name), 'utf8') }))
  .filter(({ text }) => launchesChromiumOnLinux(text));

describe('Chromium start-up env preset (#2328)', () => {
  it('finds the Linux workflows that launch Chromium', () => {
    expect(workflows.map(({ name }) => name)).toContain('ci.yml');
  });

  it.each(workflows.map(({ name, text }) => [name, text]))(
    "%s presets FC_FONTATIONS to Chromium's own value workflow-wide",
    (_name, text) => {
      expect(workflowEnv(text)).toMatch(/^ {2}FC_FONTATIONS: '1'(\s|$)/mu);
    },
  );
});
