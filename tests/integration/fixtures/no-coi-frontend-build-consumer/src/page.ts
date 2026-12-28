/**
 * A host on published packages composing the frontend-build set (epic no-coi-composable-sandbox,
 * ADR-0707): its page, `worker.ts` and `sw.ts`, nothing else of rifty's. The scenario's steps are the
 * host's; the spec hands it the snapshot's id and the project (path → base64), and reads what it saw.
 */
import { createNoCoiSandbox } from '@riftydev/sdk/no-coi/page';

const opening = createNoCoiSandbox({
  serviceWorkerUrl: '/sw.js',
  toolchain: { workerUrl: '/worker.js' },
  storage: { persistence: 'ephemeral' },
});
let stderr = '';
opening.runtime.on((event) => {
  if (event.type === 'stderr') stderr += event.chunk;
});

type Sandbox = Awaited<typeof opening>;
async function readTree(
  sandbox: Sandbox,
  dir: string,
  prefix: string,
  out: Record<string, string>,
): Promise<void> {
  const entries = await sandbox.fs.readdir(dir);
  for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.isDirectory)
      await readTree(sandbox, `${dir}/${entry.name}`, `${prefix}${entry.name}/`, out);
    else
      out[`${prefix}${entry.name}`] = btoa(
        Array.from(await sandbox.fs.readFile(`${dir}/${entry.name}`), (byte) =>
          String.fromCharCode(byte),
        ).join(''),
      );
  }
}

Object.assign(globalThis, {
  async frontendBuild(input: { snapshotId: string; files: Record<string, string> }) {
    const sandbox = await opening;
    const cwd = '/app';
    await sandbox.toolchain.applySnapshot({
      cwd,
      snapshot: {
        assetUrl: '/frontend-build-snapshot.tar.gz',
        snapshotId: input.snapshotId,
        templateId: 'frontend-build',
      },
    });
    for (const [path, base64] of Object.entries(input.files)) {
      const at = `${cwd}/${path}`;
      await sandbox.fs.mkdir(at.slice(0, at.lastIndexOf('/')), { recursive: true });
      await sandbox.fs.writeFile(
        at,
        Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
      );
    }
    const { exitCode } = await sandbox.toolchain.runBin({
      cwd,
      binPath: `${cwd}/node_modules/.bin/vite`,
      args: ['build'],
    });
    const dist: Record<string, string> = {};
    await readTree(sandbox, `${cwd}/dist`, '', dist);
    // The set has no installer: refused by name before anything is asked for.
    const install = await sandbox.toolchain
      .install({ cwd: '/no-project', registryUrl: 'http://127.0.0.1:1/npm-registry' })
      .then(
        () => 'installed',
        (error: Error) => error.message,
      );
    return {
      crossOriginIsolated,
      backend: sandbox.vfs.backend,
      exitCode,
      stderr,
      dist,
      install,
    };
  },
});
