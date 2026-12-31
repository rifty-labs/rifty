/**
 * F10: in Chromium rifty's own files come from `http(s):` and `blob:` addresses, as a program's `eval`
 * code may name itself. The program's frames keep its name; rifty's stay `node:internal/rifty`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

// Run by a module `require` loads: frames of rifty's loader on both sides of the program's.
const dep = `"use strict";
const sites = (make) => {
  const hook = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, all) => all.map((s) => [s.getFileName() ?? null, s.getScriptNameOrSourceURL() ?? null, s.isEval(), s.getEvalOrigin() ?? null, s.getFunctionName(), String(s)]);
  try { return make().stack; } finally { Error.prepareStackTrace = hook; }
};
module.exports = ['https://cdn.example.test/lib.js', 'http://localhost:3000/lib.js', 'blob:https://cdn.example.test/0a1b'].map((url) => {
  const lib = (0, eval)("(function lib() { return new Error('x') })\\n//# sourceURL=" + url);
  return { stack: lib().stack.split('\\n').slice(1).map((line) => line.trim()), sites: sites(lib) };
});`;
const source = "module.exports = require('./dep.cjs');";

interface Read {
  readonly stack: readonly string[];
  readonly sites: readonly (readonly unknown[])[];
}

test('eval code named by an http(s) or blob sourceURL keeps it; rifty frames stay hidden', async ({
  page,
}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-eval-url-')));
  const entry = join(root, 'entry.cjs');
  try {
    writeFileSync(entry, source);
    writeFileSync(join(root, 'dep.cjs'), dep);
    const node = JSON.parse(
      execFileSync(
        process.execPath,
        ['-e', `console.log(JSON.stringify(require(${JSON.stringify(entry)})))`],
        { encoding: 'utf8' },
      ),
    ) as Read[];
    await gotoHarness(page);
    const { origin, result } = await page.evaluate(
      async ({ entry, source, dep, url }) => {
        const { default: workerUrl } = await import(/* @vite-ignore */ url);
        const worker = new Worker(workerUrl, { type: 'module' });
        try {
          const result = await new Promise((resolve, reject) => {
            worker.onmessage = (event) => resolve(event.data);
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage({ entry, source, dep });
          });
          return { origin: location.origin, result };
        } finally {
          worker.terminate();
        }
      },
      {
        entry,
        source,
        dep,
        url: `/@fs${process.cwd()}/tests/browser-unit/fixtures/cjs-stack-worker.ts?worker&url`,
      },
    );
    expect(result).toHaveProperty('value');
    const rifty = (result as { value: Read[] }).value;
    expect(rifty).toHaveLength(node.length);
    for (const [index, read] of rifty.entries()) {
      const own = node[index] as Read;
      // The program's frame: Node's text and CallSite.
      expect(read.stack[0]).toBe(own.stack[0]);
      expect(read.sites[0]).toEqual(own.sites[0]);
      // rifty's own files, served from this page's origin (`blob:` ones too): never named.
      expect(JSON.stringify(read)).not.toContain(origin);
      expect(read.stack.some((line) => line.includes('(node:internal/rifty:'))).toBe(true);
      expect(read.sites.some(([file]) => file === 'node:internal/rifty')).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
