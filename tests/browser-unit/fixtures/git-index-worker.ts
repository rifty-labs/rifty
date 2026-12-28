import { Buffer } from '@riftydev/runtime-js/builtins/buffer';
import { Shell } from '@riftydev/shell';
import { OpfsFsSync, OpfsVfs } from '@riftydev/vfs';

Object.assign(globalThis, { Buffer });
const scope = self as unknown as DedicatedWorkerGlobalScope;
async function drive(data: string) {
  const surface = new OpfsVfs();
  await surface.init();
  const fs = await OpfsFsSync.init(surface);
  const shell = new Shell({ cwd: '/r', fileSystem: fs });
  const run = async (line: string) => {
    const result = await shell.run(line);
    if (result.exitCode) throw new Error(`${line}: ${result.stderr}`);
    return result.stdout;
  };
  if (data === 'start') {
    fs.mkdirSync('/r', { recursive: true });
    await run('git init -q && echo base >a && git add a && git commit -qm base && echo edit >a');
    fs.mkdirSync('/r/.git/hooks', { recursive: true });
    fs.writeFileSync(
      '/r/.git/hooks/pre-commit',
      new TextEncoder().encode('#!/bin/sh\ncheckpoint\n'),
      0o755,
    );
    shell.registerCommand('checkpoint', async (_, ctx) => {
      await fs.flush();
      scope.postMessage(ctx.env.GIT_INDEX_FILE);
      return new Promise<never>(() => {});
    });
    await run('git commit -qam interrupted');
    throw new Error('hook did not pause');
  }
  const file = String(data);
  const before = await run('git log -1 --format=%s; git status --short');
  fs.rmSync('/r/.git/hooks/pre-commit', {});
  await run('git commit -qam next');
  const after = await run('git log --format=%s; git status --short');
  const stale = await shell.run(`GIT_INDEX_FILE=${file} git add a`);
  scope.postMessage({ before, after, stale: stale.exitCode, left: fs.existsSync(file) });
}
scope.onmessage = ({ data }) => {
  drive(data).catch((e) => scope.postMessage({ error: String(e) }));
};
