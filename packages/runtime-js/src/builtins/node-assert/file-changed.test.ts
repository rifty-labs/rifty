/**
 * `assert(x)` in a CommonJS file rewritten since its load. Node quotes the text it loaded; rifty kept
 * a checksum of it, so it quotes none (compat modules.md), never the new file's.
 */
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import '../index.ts';
import { createModuleLoader } from '../../module-loader/loader.ts';

const TEXT =
  "const assert = require('assert');\nmodule.exports = (list) => assert(list.length > 1);\n";
afterEach(resetSyncMirror);

function messageAfter(rewrite: (text: string) => string, load = TEXT): string {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/a.js': load });
  setSyncMirror(vfs);
  const check = createModuleLoader(vfs, { cwd: '/work' }).require('./a.js', '/work/main.js') as (
    list: unknown[],
  ) => void;
  vfs.loadFixture({ '/work/a.js': rewrite(load) });
  try {
    check([]);
  } catch (error) {
    return (error as Error).message;
  }
  return 'passed';
}

const QUOTED = 'The expression evaluated to a falsy value:\n\n  assert(list.length > 1)\n';

it('quotes the call while the file is what was loaded, a `#!` line or not', () => {
  expect(messageAfter((text) => text)).toBe(QUOTED);
  expect(messageAfter((text) => text, `#!/usr/bin/env node\n${TEXT}`)).toBe(QUOTED);
});

it('quotes nothing of a file rewritten at the same length', () => {
  expect(messageAfter((text) => text.replace('> 1', '> 2'))).toBe('false == true');
});

it('quotes nothing of a longer file, nor of none', () => {
  expect(messageAfter((text) => `\n${text}`)).toBe('false == true');
  expect(messageAfter(() => '')).toBe('false == true');
});
