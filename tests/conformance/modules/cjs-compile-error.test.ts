import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';

function setup(files: Record<string, string>) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs);
}

// `new Function` names no file: the place stands above the error in its `stack`, as in Node. A prose
// `.txt` run as CommonJS (the opencode graph-load gate) is told by it.
describe('CJS compile error carries module context', () => {
  it('a file that is no JavaScript throws the SyntaxError of V8, its place in the stack', () => {
    const loader = setup({ '/app/broken.js': 'this is not valid javascript at all' });
    let caught: unknown;
    try {
      loader.require('./broken.js', '/app/main.js');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SyntaxError);
    expect((caught as Error).message).toBe("Unexpected identifier 'is'");
    expect((caught as Error).stack).toContain(
      '/app/broken.js:1\nthis is not valid javascript at all\n     ^^\n\nSyntaxError: ',
    );
  });

  it('a valid CJS module still loads (no false positive)', () => {
    const loader = setup({ '/app/ok.js': "module.exports = 'fine';" });
    expect(loader.require('./ok.js', '/app/main.js')).toBe('fine');
  });
});
