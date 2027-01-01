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
  // Nested: the inner text stays the engine's, as an indirect eval's.
  nested: () => eval("const inner = \\"import('./dep.mjs')\\"; eval(inner)"),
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
    catch (error) { out[name] = error.code ?? String(error); }
  }
  return out;
}`;
const TEXT = "(function f() { return import('./dep.mjs') })";
const DATA_TEXT = "(function f() { return import('data:text/javascript,export default 1') })";
/** An `eval` a text declares is not seen: a CommonJS function's own one gets the text rewritten. */
const SHADOWED =
  '() => { eval("var eval = (t) => \'given \' + t"); const t = "import(\'./dep.mjs\')"; return eval(t); }';
const FILES: Record<string, string> = {
  'dep.mjs': "export default 'dep';\n",
  'text.cjs': `module.exports = ${JSON.stringify({ text: TEXT, dataText: DATA_TEXT })};\n`,
  'a.mjs': `import texts from './text.cjs';\nconst { text, dataText } = texts;\nexport const run = ${RUN};\n`,
  'b.cjs': `const { text, dataText } = require('./text.cjs');\nexports.run = ${RUN};\n`,
  'main.cjs': `exports.run = async () => ({
    esm: await (await import('./a.mjs')).run(),
    cjs: await require('./b.cjs').run(),
    shadowed: (${SHADOWED})(),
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

it("a direct eval's text: rifty's name for import() in a function it makes, a nested eval's import()", async () => {
  const node = {
    call: 'dep',
    text: TEXT.slice(1, -1),
    'built from its text': 'dep',
    nested: 'dep',
    'data: call': 1,
    'data: built from its text': 1,
    'data: an indirect eval of its text': 1,
  };
  expect(inNode()).toEqual({ esm: node, cjs: node, shadowed: "given import('./dep.mjs')" });
  const rifty = (name: string) => {
    const error = `ReferenceError: ${name} is not defined`;
    return {
      ...node,
      text: node.text.replace('import', name),
      'built from its text': error,
      // The engine's own answer, here Node's under vitest; a browser's is its `TypeError`.
      nested: 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING',
      'data: built from its text': error,
      'data: an indirect eval of its text': error,
    };
  };
  expect(await inRifty()).toEqual({
    esm: rifty('__import'),
    cjs: rifty('__riftyDynamicImport'),
    shadowed: "given __riftyDynamicImport('./dep.mjs')",
  });
});
