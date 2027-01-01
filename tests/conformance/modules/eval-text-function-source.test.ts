import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';

// A declared gap pinned against live Node (`docs/backlog/runtime-js/eval-text-import.md`): a fix
// turns its rows red.
const ROWS = `{
  call: () => eval(text)(),
  text: () => eval(text).toString(),
  'built from its text': () => new Function('return ' + eval(text))()(),
  // Loaded before F18: the engine knows a \`data:\` URL.
  'data: call': () => eval(dataText)(),
  'data: built from its text': () => new Function('return ' + eval(dataText))()(),
  'data: an indirect eval of its text': () => (0, eval)('(' + eval(dataText) + ')')(),
}`;
const RUN = `async () => {
  const rows = ${ROWS};
  const out = {};
  for (const name in rows) {
    try { const value = await rows[name](); out[name] = value.default ?? value; }
    catch (error) { out[name] = String(error); }
  }
  return out;
}`;
const TEXT = "(function f() { return import('./dep.mjs') })";
const DATA_TEXT = "(function f() { return import('data:text/javascript,export default 1') })";
const FILES: Record<string, string> = {
  'dep.mjs': "export default 'dep';\n",
  'text.cjs': `module.exports = ${JSON.stringify({ text: TEXT, dataText: DATA_TEXT })};\n`,
  'a.mjs': `import texts from './text.cjs';\nconst { text, dataText } = texts;\nexport const run = ${RUN};\n`,
  'b.cjs': `const { text, dataText } = require('./text.cjs');\nexports.run = ${RUN};\n`,
  'main.cjs': `exports.run = async () => ({
    esm: await (await import('./a.mjs')).run(),
    cjs: await require('./b.cjs').run(),
  });\n`,
};

function inNode(): unknown {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-eval-text-')));
  try {
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(dir, name), text);
    const script = "require('./main.cjs').run().then((r) => console.log(JSON.stringify(r)))";
    const run = spawnSync(process.execPath, ['-e', script], { cwd: dir, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    return JSON.parse(run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function inRifty(): Promise<unknown> {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(Object.fromEntries(Object.entries(FILES).map(([k, v]) => [`/w/${k}`, v])));
  const main = createModuleLoader(vfs).require('/w/main.cjs', '/w/entry.cjs');
  return (main as { run(): Promise<unknown> }).run();
}

it("a function a direct eval's text makes shows rifty's name for import()", async () => {
  const node = {
    call: 'dep',
    text: TEXT.slice(1, -1),
    'built from its text': 'dep',
    'data: call': 1,
    'data: built from its text': 1,
    'data: an indirect eval of its text': 1,
  };
  expect(inNode()).toEqual({ esm: node, cjs: node });
  const rifty = (name: string) => {
    const error = `ReferenceError: ${name} is not defined`;
    return {
      ...node,
      text: node.text.replace('import', name),
      'built from its text': error,
      'data: built from its text': error,
      'data: an indirect eval of its text': error,
    };
  };
  expect(await inRifty()).toEqual({
    esm: rifty('__import'),
    cjs: rifty('__riftyDynamicImport'),
  });
});
