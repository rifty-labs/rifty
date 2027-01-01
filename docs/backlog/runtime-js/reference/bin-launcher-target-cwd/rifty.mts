import { writeFileSync } from 'node:fs';
const [tree, name] = process.argv.slice(2) as [string, string];
const { files, links, targets, preloads, args, cwds } = await import('./matrix.mjs');
await import(`${tree}/packages/runtime-js/src/builtins/index.ts`);
const { MemoryFsSync, setSyncMirror } = await import(`${tree}/packages/vfs/src/internal/index.ts`);
const { runNodeEntry } = await import(`${tree}/packages/runtime-js/src/builtins/node-entry.ts`);
const { NodeProcess } = await import(`${tree}/packages/runtime-js/src/builtins/process.ts`);
const orig = Object.getOwnPropertyDescriptor(globalThis, 'process')!;
const g = globalThis as Record<string, unknown>;
const out: Record<string, string> = {};
for (const [p, text] of Object.entries(preloads))
  for (const c of cwds)
    for (const t of targets) {
      const vfs = new MemoryFsSync();
      setSyncMirror(vfs);
      vfs.loadFixture({
        ...Object.fromEntries(Object.entries(files).map(([f, x]) => [`/${f}`, x])),
        '/pre.cjs': text,
        '/noop.cjs': '',
        '/proj/node_modules/.bin/cli': `#!/usr/bin/env node\nimport('${t}');\n`,
      });
      for (const [f, x] of Object.entries(links)) vfs.symlinkSync(x, `/${f}`);
      const proc = new NodeProcess();
      proc.execArgv = args(p, '');
      proc.env = {};
      proc.argv = ['node', '/proj/node_modules/.bin/cli'];
      Object.defineProperty(globalThis, 'process', { value: proc, configurable: true });
      proc.chdir(`/${c}`);
      let ran = '';
      g.__ran = (...a: unknown[]) => {
        ran += JSON.stringify(a);
      };
      let r = '';
      try {
        await runNodeEntry({
          vfs,
          entryPath: '/proj/node_modules/.bin/cli',
          cwd: `/${c}`,
          bin: true,
        });
        await new Promise((d) => setTimeout(d, 4));
      } catch (e) {
        const x = e as Error & { code?: string };
        r = `ERR ${x.code ?? x.name} ${x.message.split('\n')[0]}`;
      }
      Object.defineProperty(globalThis, 'process', orig);
      out[`${p} | ${c} | ${t}`] = ran + r;
    }
writeFileSync(`${name}.json`, JSON.stringify(out));
process.exit(0);
