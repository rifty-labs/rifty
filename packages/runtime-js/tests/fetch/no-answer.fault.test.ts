import '../../src/builtins/index.ts';
import { afterAll, expect, it, vi } from 'vitest';
import { spawn } from '../../src/builtins/child_process.ts';
import { installNodeFetch } from '../../src/builtins/fetch/install.ts';
import { writeFileSync } from '../../src/builtins/fs.ts';
import { riftyProcess } from '../../src/builtins/process.ts';

// A browser's end of it, as a Worker of a `blob:` URL sees it; a program over it in Chromium: tests/fixtures/byte-clients/no-answer.mjs.
const original = globalThis.fetch;
vi.stubGlobal('location', { protocol: 'blob:', origin: 'https://app.test' });
let refuse: (() => void) | undefined;
globalThis.fetch = () =>
  new Promise((_, reject) => {
    refuse = () => reject(new TypeError('Failed to fetch'));
  });
installNodeFetch(globalThis as never);
afterAll(() => {
  globalThis.fetch = original;
  vi.unstubAllGlobals();
});

it.each([
  ['prints its own warning', "fetch('http://child.test/').catch(() => console.log('caught'))", 1],
  ['that has left warns nobody', "fetch('http://left.test/').catch(() => {}); process.exit(0)", 0],
])('a same-realm child %s', async (_, source, warnings) => {
  const parent = vi.spyOn(riftyProcess, 'emitWarning').mockImplementation(() => {});
  writeFileSync('/child.cjs', source);
  const child = spawn('node', ['/child.cjs']);
  let err = '';
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  await vi.waitFor(() => expect(refuse).toBeDefined());
  if (warnings === 0) await closed;
  refuse?.();
  refuse = undefined;
  await closed;
  await new Promise(setImmediate);
  expect(err.split('[RIFTY_FETCH_FAILED]').length - 1).toBe(warnings);
  expect(parent).not.toHaveBeenCalled();
  parent.mockRestore();
});

it('tells of an http: site under an https: page, and nothing of the URL but its origin', async () => {
  const asked = fetch('http://site.test/secret?key=1').catch((reason) => reason);
  await vi.waitFor(() => expect(refuse).toBeDefined());
  refuse?.();
  const error = await asked;
  expect(error.cause.message).toContain('no answer from http://site.test can be read here');
  expect(error.cause.message).toContain('is http: under an https: page');
  expect(error.cause.message).not.toContain('secret');
});
