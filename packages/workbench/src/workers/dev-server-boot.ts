/// <reference lib="webworker" />
/**
 * Node-server boot core (ADR-0148 / ADR-0150 P6b). The supervised child runs
 * the template entry against the owner's remote VFS and waits for listen(). Vite runs through its installed `.bin`
 * in node-entry-bootstrap; it has no curated path here.
 *
 * IMPORTANT: NO top-level side effects. Builtin registrars stay in the entry.
 */
import { listPorts, onRegistryChange } from '@riftydev/net';
import { Console } from '@riftydev/runtime-js/builtins/console';
import { createModuleLoader, installGuestRealm } from '@riftydev/runtime-js/internal';
import { dirname, normalizePath, syncMirror } from '@riftydev/vfs/internal';
import type { NodeServerPackageConfig } from '../workbench/internal/project-package-config.ts';
import { watchPorts } from './port-watch.ts';

const enc = new TextEncoder();

type Loader = ReturnType<typeof createModuleLoader>;

async function waitForListeningPort(port: number, timeoutMs: number): Promise<void> {
  let unsubscribe: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      unsubscribe = watchPorts({
        listPorts,
        subscribe: onRegistryChange,
        post: (ports) => {
          if (ports.includes(port)) resolve();
        },
      });
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `[workbench/worker] entry never started listening on port ${port}, or closed it — a node-server template entry must call listen(process.env.PORT) and stay on it`,
            ),
          ),
        timeoutMs,
      );
    });
  } finally {
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type DevServerLog = (chunk: string, stream: 'stdout' | 'stderr') => void;

async function bootNodeServer(
  cfg: NodeServerPackageConfig,
  loader: Loader,
  log: DevServerLog,
): Promise<void> {
  const writer = (stream: 'stdout' | 'stderr') => ({
    write(chunk: string): boolean {
      log(chunk, stream);
      return true;
    },
  });
  (globalThis as { console: unknown }).console = new Console(writer('stdout'), writer('stderr'));

  // `cfg` carries guest paths (ADR-0531): the entry as `pwd`/diagnostics name it.
  log(`[workbench/worker] starting server ${cfg.entryPath} on port ${cfg.port}…\n`, 'stdout');
  // From itself: the process's entry is a path, not a URL.
  await loader.import(cfg.entryPath, cfg.entryPath);
  await waitForListeningPort(cfg.port, 10_000);
  log(`[workbench/worker] server is listening on internal port ${cfg.port}\n`, 'stdout');
}

export async function bootDevServer(opts: {
  readonly cfg: NodeServerPackageConfig;
  readonly publishSnapshot: () => void;
  readonly log: DevServerLog;
}): Promise<void> {
  const { cfg, publishSnapshot, log } = opts;
  const { root, port } = cfg;
  const seedFs = syncMirror();

  seedFs.mkdirSync(root, { recursive: true });
  if (!seedFs.existsSync(`${root}/package.json`)) {
    seedFs.writeFileSync(`${root}/package.json`, enc.encode(cfg.packageJson));
  }
  for (const [seedPath, content] of Object.entries(cfg.seedFiles)) {
    const np = normalizePath(seedPath);
    if (np === `${root}/package.json`) continue;
    seedFs.mkdirSync(dirname(np), { recursive: true });
    if (!seedFs.existsSync(np)) seedFs.writeFileSync(np, enc.encode(content));
  }
  publishSnapshot();

  installGuestRealm();
  const loader = createModuleLoader(seedFs, { cwd: root });

  globalThis.process.env.PORT = String(port);
  await bootNodeServer(cfg, loader, log);
  publishSnapshot();

  log('[workbench/worker] preview bridge ready\n', 'stdout');
}
