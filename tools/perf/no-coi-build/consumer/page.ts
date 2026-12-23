/** The embedder's page: packages/rifty/README.md §Headerless toolchain, nothing else. */
import { createSandbox } from '@riftydev/sdk';

const ROOT = '/project';
const persistence = new URLSearchParams(location.search).get('storage') as 'required' | 'ephemeral';
const output: string[] = [];

async function open() {
  if (crossOriginIsolated) throw new Error('the bench page must not be cross-origin isolated');
  const sandbox = await createSandbox({
    requireCrossOriginIsolation: false,
    toolchain: { workerUrl: '/worker/worker.js' },
    storage: { namespace: 'bench', persistence },
    startupTimeoutMs: 600_000,
  });
  const bootMs = performance.now(); // since navigation start: the page's own bundle counts
  // Ready on the server's clock: what the Worker fetches after it (ADR-0620) is not before ready.
  const readyAt = performance.timeOrigin + bootMs;
  if (sandbox.swError !== undefined) throw new Error(sandbox.swError);
  const backend = persistence === 'required' ? 'opfs' : 'memory';
  if (sandbox.vfs.backend !== backend) throw new Error(`storage is ${sandbox.vfs.backend}`);
  sandbox.runtime.on((event) => {
    if (event.type === 'stdout' || event.type === 'stderr') output.push(event.chunk);
  });
  return { sandbox, bootMs, readyAt };
}

const opened = open();
// For a driver with no inspector on the page (bench `pairs`): ready, or why not, in the title.
opened.then(
  ({ bootMs }) => {
    document.title = `bench ${JSON.stringify({ bootMs })}`;
  },
  (error: unknown) => {
    document.title = `bench ${JSON.stringify({ error: String(error) })}`;
  },
);

async function timed(operation: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await operation();
  return performance.now() - started;
}

const bench = {
  async boot() {
    const { bootMs, readyAt } = await opened;
    return { bootMs, readyAt };
  },
  async write(files: Record<string, string>) {
    const { sandbox } = await opened;
    for (const [path, base64] of Object.entries(files)) {
      const target = `${ROOT}/${path}`;
      await sandbox.fs.mkdir(target.slice(0, target.lastIndexOf('/')), { recursive: true });
      await sandbox.fs.writeFile(target, Uint8Array.fromBase64(base64));
    }
  },
  async applySnapshot(snapshot: { assetUrl: string; snapshotId: string; templateId: string }) {
    const { sandbox } = await opened;
    return timed(() => sandbox.toolchain.applySnapshot({ cwd: ROOT, snapshot }));
  },
  async install() {
    const { sandbox } = await opened;
    return timed(() => sandbox.toolchain.install({ cwd: ROOT, registryUrl: '/npm-registry' }));
  },
  async build() {
    const { sandbox } = await opened;
    return timed(async () => {
      const { exitCode } = await sandbox.toolchain.runBin({
        cwd: ROOT,
        binPath: `${ROOT}/node_modules/.bin/vite`,
        args: ['build'],
      });
      if (exitCode !== 0) throw new Error(`vite build exited ${exitCode}\n${output.join('')}`);
    });
  },
  async esbuild(): Promise<string> {
    const { sandbox } = await opened;
    const manifest = await sandbox.fs.readFile(`${ROOT}/node_modules/esbuild/package.json`);
    return JSON.parse(new TextDecoder().decode(manifest)).version;
  },
  async dist() {
    const { sandbox } = await opened;
    const files: Record<string, string> = {};
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await sandbox.fs.readdir(`${ROOT}/dist${dir}`)) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory) await walk(path);
        else files[path.slice(1)] = (await sandbox.fs.readFile(`${ROOT}/dist${path}`)).toBase64();
      }
    };
    await walk('');
    return files;
  },
};

Object.assign(globalThis, { bench });
