import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { type NodeFileProgram, runNodeFileOracle } from './fixtures/node-file-programs.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// The SDK's runtime Worker started without `storage` is on OPFS's `files` layout: an fsync waits for the
// drain, and one drain answers every fsync behind it; `statfs` waits for `navigator.storage.estimate()`.
// An `exit()` or a fatal error in the first callback ends the program there, as Node's process: no other
// callback, no late write reaches OPFS (B05). Each program is symmetric (the first callback to run ends
// it), so live Node's line does not race.

const HEAD = `const fs = require('node:fs'); const P = (n) => require('node:path').join(process.cwd(), n);
const log = (s) => fs.writeSync(1, s + '\\n'); let n = 0;
process.on('exit', (c) => log('exit ' + c));
`;
const OPEN = `const fd = fs.openSync(P('f'), 'w'); fs.writeSync(fd, 'x');\n`;
const cb = (end: string) => `const cb = (e) => { const i = ++n; log('cb ' + (e ? e.code : null));
  if (i === 1) ${end}; fs.writeFileSync(P('marker' + i), 'late'); };\n`;
const then = `const then = () => { const i = ++n; log('then'); if (i === 1) process.exit(3);
  fs.writeFileSync(P('marker' + i), 'late'); };\n`;
const EXIT = 'process.exit(3)';

const bodies: Record<string, string> = {
  'fsync twice, exit()': `${OPEN}${cb(EXIT)}fs.fsync(fd, cb); fs.fsync(fd, cb);`,
  'fsync and fdatasync, exit()': `${OPEN}${cb(EXIT)}fs.fsync(fd, cb); fs.fdatasync(fd, cb);`,
  'fdatasync twice, exit()': `${OPEN}${cb(EXIT)}fs.fdatasync(fd, cb); fs.fdatasync(fd, cb);`,
  'fsync three times, exit()': `${OPEN}${cb(EXIT)}fs.fsync(fd, cb); fs.fsync(fd, cb); fs.fsync(fd, cb);`,
  'fsync twice, a throw': `${OPEN}${cb("throw new Error('first')")}fs.fsync(fd, cb); fs.fsync(fd, cb);`,
  'FileHandle.sync twice, exit()': `${then}fs.promises.open(P('f'), 'w').then(async (file) => {
  await file.write('x'); file.sync().then(then); file.datasync().then(then); });`,
  'statfs twice, exit()': `${cb(EXIT)}fs.statfs(P('.'), cb); fs.statfs(P('.'), cb);`,
  'promises.statfs twice, exit()': `${then}fs.promises.statfs(P('.')).then(then); fs.promises.statfs(P('.')).then(then);`,
};
const programs: NodeFileProgram[] = Object.entries(bodies).map(([name, body]) => ({
  name,
  files: { 'main.js': HEAD + body },
  argv: ['main.js'],
  witness: 'marker2',
}));

test('SDK runtime Worker without storage: nothing runs or lands after an exit in a late-answered callback', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const expected = await Promise.all(
    programs.map(async (one) => {
      const { stdout } = await runNodeFileOracle(one);
      return { name: one.name, stdout };
    }),
  );
  await page.goto('/unit-harness.html');
  const observed = await page.evaluate(
    async ({ root, programs }) => {
      const host = (await import(
        /* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`
      )) as {
        spawnRuntime(options: { readonly workerUrl: string }): {
          eval(code: string): Promise<unknown>;
          on(handler: (event: { type: string; chunk?: string }) => void): () => void;
          fs: { flush(): Promise<unknown> };
          dispose(): void;
        };
      };
      const start = () => {
        const runtime = host.spawnRuntime({
          workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
        });
        const run = { runtime, out: '', heard: () => {} };
        runtime.on((event) => {
          if (event.type !== 'stdout') return;
          run.out += event.chunk ?? '';
          run.heard();
        });
        return run;
      };
      /** Once `run` has printed a line `pattern` matches. */
      const printed = (run: ReturnType<typeof start>, pattern: RegExp) =>
        new Promise<void>((resolve) => {
          run.heard = () => {
            if (pattern.test(run.out)) resolve();
          };
          run.heard();
        });
      const opfs = await navigator.storage.getDirectory();
      const read = async (dir: string, name: string): Promise<string | null> => {
        try {
          const handle = await (await opfs.getDirectoryHandle(dir)).getFileHandle(name);
          return await (await handle.getFile()).text();
        } catch {
          return null;
        }
      };
      // The path under test: this realm's store answers fsync later (its Sync form cannot wait).
      const probe = start();
      await probe.runtime.eval(`const fs = require('node:fs');
        try { fs.fsyncSync(fs.openSync('/layout', 'w')); console.log('answered in the call'); }
        catch (e) { console.log(e.name + ' ' + e.message.split(' (')[0]); }`);
      await printed(probe, /\n/u);
      probe.runtime.dispose();
      const rows: { name: string; stdout: string }[] = [];
      // Each program in a runtime of its own, as Node's in its own process (a fatal error ends it).
      for (const [index, one] of programs.entries()) {
        const dir = `b05-${index}`;
        const run = start();
        try {
          await run.runtime
            .eval(
              `require('node:fs').mkdirSync('/${dir}'); process.chdir('/${dir}');\n${one.files['main.js']}`,
            )
            .catch(() => {});
          await printed(run, /^exit \d+$/mu);
          // What the end's job left runs before the Worker takes the next message; then the late writes'
          // own drain. A runtime a fatal error ended answers neither.
          // The REPL echoes the barrier's value: the program's output ends at it.
          await run.runtime.eval("'b05-barrier'").catch(() => {});
          await run.runtime.fs.flush().catch(() => {});
        } finally {
          run.runtime.dispose();
        }
        const late = await Promise.all(['marker2', 'marker3'].map((m) => read(dir, m)));
        // As the oracle's witness line: what `marker2` holds; `marker3` never lands either.
        rows.push({
          name: one.name,
          // The runtime's stdout event ends each write with its own line break: blank lines dropped.
          stdout: `${run.out.split(/^.*b05-barrier.*$/mu)[0]?.replace(/\n+/gu, '\n')}witness=${late[0] ?? 'absent'}\n${late[1] === null ? '' : 'marker3 landed\n'}`,
        });
      }
      return { layout: probe.out.trim(), rows };
    },
    { root: repoRoot, programs },
  );
  expect(observed.layout).toBe('NotImplementedError Not implemented: fs.fsyncSync');
  expect(observed.rows).toEqual(expected);
});
