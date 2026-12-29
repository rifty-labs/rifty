import '../../src/builtins/index.ts';
import { delegatesDns } from '@riftydev/io';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from '../../src/builtins/child_process.ts';
import { installNodeFetch } from '../../src/builtins/fetch/install.ts';
import { writeFileSync } from '../../src/builtins/fs.ts';
import { dns } from '../../src/builtins/null-net-stubs.ts';
import { riftyProcess } from '../../src/builtins/process.ts';

/** A same-realm child runs it; how often each of rifty's own words is in its stderr, and that text. */
async function stderrOf(source: string): Promise<string> {
  writeFileSync('/told.cjs', source);
  const child = spawn('node', ['/told.cjs']);
  let err = '';
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  await new Promise((resolve) => child.once('close', resolve));
  return err;
}
const times = (text: string, word: string) => text.split(word).length - 1;

// A browser's end of it, as a Worker of a `blob:` URL sees it; a program over it in Chromium: tests/fixtures/byte-clients/no-answer.mjs.
const original = globalThis.fetch;
vi.stubGlobal('location', { protocol: 'blob:', origin: 'https://app.test' });
let refuse: (() => void) | undefined;
let hostAnswers: ((url: string) => Response | null) | undefined;
globalThis.fetch = (url, init) =>
  new Promise((resolve, reject) => {
    if (hostAnswers !== undefined) {
      const answer = hostAnswers(String(url));
      const settle = () =>
        init?.signal?.aborted
          ? reject(init.signal.reason)
          : answer
            ? resolve(answer)
            : reject(new TypeError('Failed to fetch'));
      setTimeout(settle, 5);
      return;
    }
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

describe('rifty says why before the program hears of the failure', () => {
  const direct = globalThis.fetch;
  const answers = (host: (url: string) => Response | null) => {
    hostAnswers = host;
  };
  afterEach(() => {
    hostAnswers = undefined;
    expect(globalThis.fetch).toBe(direct);
  });

  const CAUGHT = "() => console.error('caught')";
  it.each([
    ['one request', `fetch('http://a.test/').catch(${CAUGHT})`],
    [
      'three mirrors in Promise.any',
      `const ask = () => fetch('http://a.test/'); Promise.any([ask(), ask(), ask()]).catch(${CAUGHT})`,
    ],
  ])('a program with %s: once', async (_, source) => {
    answers(() => null);
    const err = await stderrOf(source);
    expect(times(err, '[RIFTY_FETCH_FAILED]')).toBe(1);
    expect(err.indexOf('[RIFTY_FETCH_FAILED]')).toBeLessThan(err.indexOf('caught'));
  });

  it('five tries, one after another: once, before the first is over', async () => {
    answers(() => null);
    const warned = vi.spyOn(riftyProcess, 'emitWarning').mockImplementation(() => {});
    for (let i = 0; i < 5; i++) {
      await expect(fetch('http://tries.test/')).rejects.toThrow('fetch failed');
      expect(warned).toHaveBeenCalledTimes(1);
    }
    warned.mockRestore();
  });

  it.each([
    ['whose request is answered', "fetch('http://a.test/').then(() => {})"],
    [
      'whose request it aborts',
      "const stop = new AbortController(); fetch('http://a.test/', { signal: stop.signal }).catch(() => {}); stop.abort()",
    ],
  ])('nothing to a program %s', async (_, source) => {
    answers((url) => Object.defineProperty(new Response('ok'), 'url', { value: url }));
    expect(await stderrOf(source)).toBe('');
  });

  const DNS = '[RIFTY_DNS_LOOKUP]';
  const say = '(e) => console.error(e.message)';
  it.each([
    ['the callback form', `require('dns').lookup('github.test', ${say})`],
    ['the promise form', `require('dns').promises.lookup('github.test').catch(${say})`],
    [
      'both, again and again',
      `const { lookup, promises } = require('dns');
const one = () => new Promise((r) => lookup('github.test', r));
(async () => { for (let i = 0; i < 3; i++) await one(); await promises.lookup('github.test').catch(${say}) })()`,
    ],
  ])('a name of the outside by %s: once, the error as before', async (_, source) => {
    const err = await stderrOf(source);
    expect(times(err, DNS)).toBe(1);
    expect(err).toContain("dns.lookup: a browser tells no program the address of 'github.test'");
    expect(err).toContain("Not implemented: dns.lookup('github.test')\n");
    expect(err.indexOf(DNS)).toBeLessThan(err.indexOf('Not implemented'));
  });

  it('a line for each name', async () => {
    const err = await stderrOf(
      "const { lookup } = require('dns'); lookup('a.test', () => lookup('b.test', () => {}))",
    );
    expect(times(err, DNS)).toBe(2);
  });

  it("nothing of this machine's own names and addresses", async () => {
    const source = `const dns = require('dns');
for (const name of ['localhost', 'app.localhost', '127.0.0.1', '::1', require('os').hostname()]) dns.lookup(name, () => {});`;
    expect(await stderrOf(source)).toBe('');
  });

  it('nothing of what the HTTP client asks an agent, as for each request of npm', async () => {
    const warned = vi.spyOn(riftyProcess, 'emitWarning').mockImplementation(() => {});
    const heard = new Promise((resolve) => {
      expect(delegatesDns('agent.test', () => dns.lookup('agent.test', {}, resolve))).toBe(true);
    });
    expect(await heard).toMatchObject({ feature: "dns.lookup('agent.test')" });
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });
});
