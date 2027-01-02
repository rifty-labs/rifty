/**
 * Differential parity for `filenameToUrl` (`module-url.ts`) against Node's `url.pathToFileURL`:
 * clean canonical POSIX paths take the zero-URL fast path (no `URL` / `ada.wasm` instantiation),
 * every edge character and non-canonical path agrees with Node, and prototype pollution of
 * `RegExp.prototype` / `String.prototype` does not break it.
 */
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import { filenameToUrl } from './module-url.ts';

describe('filenameToUrl vs Node url.pathToFileURL', () => {
  it('matches Node on clean canonical POSIX paths', () => {
    const cleanPaths = [
      '/',
      '/a',
      '/a/',
      '/a/b/c.mjs',
      '/workspace/src/index.ts',
      '/workspace/node_modules/@scope/pkg-1.2.3/dist/index.mjs',
      '/.a',
      '/..a',
      '/a.',
      '/a..',
      '/a/...',
      '/a/.hidden/file..mjs',
      "/a/!$&'()*+,-.:;=@_09AZaz/b.js",
    ];
    for (const p of cleanPaths) {
      const want = pathToFileURL(p).href;
      expect(filenameToUrl(p), p).toBe(want);
      expect(want, `expected ${p} to need no encoding`).toBe(`file://${p}`);
    }
  });

  it('matches Node for every ASCII code point 0x00..0x7f', () => {
    for (let code = 0; code < 128; code++) {
      const ch = String.fromCharCode(code);
      const p = `/a${ch}b`;
      expect(filenameToUrl(p), `code=0x${code.toString(16).padStart(2, '0')}`).toBe(
        pathToFileURL(p).href,
      );
    }
  });

  it('matches Node on reserved, encoded, control, non-ASCII, and non-canonical paths', () => {
    const paths = [
      '/a b/c d.mjs',
      '/a%20b/c%25d.mjs',
      '/a#hash/b.mjs',
      '/a?query=1/b.mjs',
      '/a\\b/c.mjs',
      '/a[1]/b]2.mjs',
      '/a^b/`c`/d.mjs',
      '/a{1}/b}2/c|d.mjs',
      '/a;b:c@d&e=f+g$h,i.mjs',
      "/a'b(c)d*e!f~g.mjs",
      '/a/café/日本語/😀.mjs',
      '/a/\ud800/lone.mjs',
      '/a/./b.mjs',
      '/a/../b.mjs',
      '/a/.',
      '/a/..',
      '/a/./',
      '/a/../',
      '/.',
      '/..',
      '/./',
      '/../',
      '/a/b/',
      '//double',
      '//double/path.mjs',
      '/a//b/c.mjs',
      '/a//b/',
      '///',
    ];
    for (const p of paths) {
      expect(filenameToUrl(p), JSON.stringify(p)).toBe(pathToFileURL(p).href);
    }
  });

  it('preserves relative paths and formats loader builtins', () => {
    for (const rel of ['', 'foo/bar.mjs', './a.mjs', '../b.mjs', 'node:not-a-real-builtin']) {
      expect(filenameToUrl(rel), JSON.stringify(rel)).toBe(rel);
    }
    expect(filenameToUrl('fs')).toBe('node:fs');
    expect(filenameToUrl('node:fs')).toBe('node:fs');
    expect(filenameToUrl('path')).toBe('node:path');
  });

  it('resists prototype pollution of RegExp.prototype and String.prototype', () => {
    const savedTest = RegExp.prototype.test;
    const savedExec = RegExp.prototype.exec;
    const savedCharCodeAt = String.prototype.charCodeAt;
    const savedStartsWith = String.prototype.startsWith;
    const savedSlice = String.prototype.slice;
    try {
      RegExp.prototype.test = () => {
        throw new Error('poisoned test');
      };
      RegExp.prototype.exec = () => {
        throw new Error('poisoned exec');
      };
      String.prototype.charCodeAt = () => {
        throw new Error('poisoned charCodeAt');
      };
      String.prototype.startsWith = () => {
        throw new Error('poisoned startsWith');
      };
      String.prototype.slice = () => {
        throw new Error('poisoned slice');
      };
      expect(filenameToUrl('/workspace/node_modules/@scope/pkg/index.mjs')).toBe(
        'file:///workspace/node_modules/@scope/pkg/index.mjs',
      );
      expect(filenameToUrl('/')).toBe('file:///');
      expect(filenameToUrl('/a/b/')).toBe('file:///a/b/');
    } finally {
      RegExp.prototype.test = savedTest;
      RegExp.prototype.exec = savedExec;
      String.prototype.charCodeAt = savedCharCodeAt;
      String.prototype.startsWith = savedStartsWith;
      String.prototype.slice = savedSlice;
    }
  });

  it('skips URL construction on clean canonical POSIX paths and falls back otherwise', async () => {
    const RealURL = globalThis.URL;
    let urlCalls = 0;
    const TrackedURL = new Proxy(RealURL, {
      construct(target, args, newTarget) {
        urlCalls++;
        return Reflect.construct(target, args, newTarget) as URL;
      },
    });
    vi.resetModules();
    globalThis.URL = TrackedURL;
    try {
      const fresh = await import('./module-url.ts');
      urlCalls = 0;
      for (const p of [
        '/',
        '/workspace/index.mjs',
        '/workspace/node_modules/@scope/pkg-1.0.0/dist/entry.mjs',
        '/a/b/',
        "/a/!$&'()*+,-.:;=@_09AZaz.mjs",
      ]) {
        expect(fresh.filenameToUrl(p)).toBe(`file://${p}`);
      }
      expect(urlCalls).toBe(0);

      for (const p of [
        '/a b.mjs',
        '/a%20b.mjs',
        '/a#b.mjs',
        '/a?b.mjs',
        '/a~b.mjs',
        '/a/./b.mjs',
        '/a/../b.mjs',
        '//double',
        '/a/café.mjs',
      ]) {
        const before = urlCalls;
        expect(fresh.filenameToUrl(p)).toBe(pathToFileURL(p).href);
        expect(urlCalls, p).toBeGreaterThan(before);
      }
    } finally {
      globalThis.URL = RealURL;
      vi.resetModules();
    }
  });
});
