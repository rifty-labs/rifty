import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BootResult } from './boot.ts';
import { saveAffordance, storageModeFromBoot } from './glue/degraded-storage.ts';

// The browser UI transitively imports xterm and cannot run in node vitest.
// Keep only client-only JSX/composition pins here. Semantic behavior belongs
// to adapters/*.contract.test.ts and browser e2e.
const entrySource = readFileSync(fileURLToPath(new URL('./App.tsx', import.meta.url)), 'utf8');
const appSource = readFileSync(
  fileURLToPath(new URL('./adapters/playground-app.tsx', import.meta.url)),
  'utf8',
);
const streamsCompatSrc = readFileSync(
  fileURLToPath(new URL('../../../docs/public/compat/streams.md', import.meta.url)),
  'utf8',
);
const httpCompatSrc = readFileSync(
  fileURLToPath(new URL('../../../docs/public/compat/http.md', import.meta.url)),
  'utf8',
);
const streamInteropAdrSrc = readFileSync(
  fileURLToPath(
    new URL(
      '../../../docs/adr/net/0154-http-stream-interop-and-drain-contract.md',
      import.meta.url,
    ),
  ),
  'utf8',
);

describe('App semantic companion boundary', () => {
  it('re-exports the semantic App entry and consumes one already-admitted companion', () => {
    expect(entrySource).toContain("export { App } from './adapters/playground-app.tsx'");
    expect(appSource).toContain('readonly workbench: PlaygroundWorkbench;');
    expect(appSource).toContain('createPlaygroundAppWorkbenchOwnership(props.workbench)');
    expect(appSource).not.toContain('openPlaygroundAppWorkbench');
  });

  it('owns no worker, VFS, catalog, Git, or TypeScript transport', () => {
    for (const retired of [
      'startWorkspaceOwner',
      'WorkspaceOwnerHandle',
      'OwnerRpcFs',
      'SnapshotFs',
      'bridgeGitOwnerRpc',
      'bridgeProjectIndex',
      'createTsLanguageServiceClient',
      'createWorkspaceLifecycle',
      'createProjectIndexBoot',
    ]) {
      expect(appSource, retired).not.toContain(retired);
    }
  });
});

describe('App client-only semantic bindings', () => {
  it('binds the editor mirror to the project session files', () => {
    expect(appSource).toContain(
      'const mirror = createPlaygroundProjectMirror(context.session.files)',
    );
  });

  it('routes editor documents and explorer mutations through the active session', () => {
    expect(appSource).toContain(
      'const documents = createPlaygroundDocumentWriter(context.session.documents)',
    );
    expect(appSource).toContain('const mutations = createPlaygroundFileMutations(');
    expect(appSource).toContain('return project.documents.write(path, content)');
    expect(appSource).toContain('root="/"');
    expect(appSource).toContain("root={() => '/'}");
  });

  it('binds diagnostics and providers to the active session TypeScript tool', () => {
    expect(appSource).toContain('client: project.context.tools.typescript');
  });

  it('binds SCM to the active session and disposes its subscription', () => {
    expect(appSource).toContain('context.tools.scm.subscribe(setScmSnapshot)');
    expect(appSource).toContain('project.unsubscribeScm()');
    expect(appSource).toContain('project.context.tools.scm.diff(change)');
  });

  it('routes archive through the active session', () => {
    expect(appSource).toContain('project.context.tools.archive.export()');
    expect(appSource).toContain('project.context.tools.archive.import(json)');
  });

  it('routes terminal operations and rejected commands through the semantic terminal adapter', () => {
    expect(appSource).toContain('createPlaygroundTerminalUi(context.session)');
    expect(appSource).toContain(
      'onRawInput={(id, data) => void bound()?.terminal.write(id, data)}',
    );
    expect(appSource).toContain(
      'onResize={(id, dims) => void bound()?.terminal.resize(id, dims.cols, dims.rows)}',
    );
    expect(appSource).toContain("terminalWriters.get(id)?.(`${errorMessage(error)}\\n`, 'stderr')");
  });

  it('subscribes to semantic previews and opens their routed URL in an opener-owned iframe', () => {
    expect(appSource).toContain("globalThis.window?.open('', '_blank')");
    expect(appSource).toContain('<iframe src="${');
    expect(appSource).toContain('context.tools.previews.subscribe(setPreviewPorts)');
    expect(appSource).not.toContain('refreshKey=');
  });
});

describe('App user-visible safety and honesty', () => {
  it('wires Export to the real archive and describes Share as link-only', () => {
    expect(appSource).toContain('onExport={() => void exportArchive()}');
    expect(appSource).toContain("'Link copied — opens this playground'");
  });

  it('prompts before unload for unproved durability or dirty memory-backed state', () => {
    expect(appSource).toContain(
      "if (healthUi.persistenceAtRisk() || (storageMode() === 'memory' && store.dirty()))",
    );
    expect(appSource).toContain(
      "globalThis.window?.addEventListener('beforeunload', onBeforeUnload)",
    );
  });

  it('labels the empty and Scratch states honestly', () => {
    expect(appSource).toContain('scratchDisplayName(activeGlyph().label)');
    expect(appSource).toContain("return 'Choose project'");
    expect(appSource).not.toContain("'Untitled scratch'");
  });
});

describe('stream compat docs', () => {
  it('claims Readable.toWeb and the Writable/Duplex WHATWG bridge', () => {
    expect(streamsCompatSrc).toContain('| `Readable.toWeb` | ✅ |');
    expect(streamsCompatSrc).toContain('`Writable.toWeb`');
    expect(streamsCompatSrc).toContain('`Duplex.toWeb`');
    expect(streamsCompatSrc).not.toContain('| `Writable.toWeb` | ❌ |');
    expect(streamsCompatSrc).not.toContain('| `Readable.toWeb` / `Writable.toWeb` | ❌ |');
    expect(streamInteropAdrSrc).toContain('Correction 2026-06-29');
    expect(streamInteropAdrSrc).toContain('Readable.toWeb()');
  });
});

describe('http compat docs', () => {
  it('tells whose rawHeaders are as sent, and whose are fetch-normalized', () => {
    expect(httpCompatSrc).toContain('headers and `rawHeaders` with their case, order and repeats');
    expect(httpCompatSrc).toContain(
      "The program's `fetch` and the preview ask by a fetch `Request`: the path normalised, header names lower-cased and sorted",
    );
  });

  it('tells a dev server that checks Origin that its page is on localhost', () => {
    expect(httpCompatSrc).toContain('`Host` and `Origin` of a page on `http://localhost:<port>`');
    expect(httpCompatSrc).toContain(
      'on a deployed site without `allowedDevOrigins` or `allowedHosts`',
    );
    expect(httpCompatSrc).not.toContain('allow-list the exact');
  });
});

describe('App degraded path wiring', () => {
  const memoryBoot: BootResult = {
    vfsBoot: { backend: 'memory' },
    storage: { available: false },
  } as BootResult;
  const opfsBoot: BootResult = {
    vfsBoot: { backend: 'opfs' },
    storage: { available: true, persistedBefore: true, persistedAfter: true },
  } as BootResult;

  it('derives memory/opfs mode from the real boot backend', () => {
    expect(storageModeFromBoot(memoryBoot)).toBe('memory');
    expect(storageModeFromBoot(opfsBoot)).toBe('opfs');
  });

  it('gates DegradedBanner and StatusBar from one storage mode', () => {
    expect(appSource).toContain('const initialStorageMode = storageModeFromBoot(props.boot)');
    expect(appSource).toContain('degradedBannerVisible({');
    expect(appSource).toContain('storageMode={storageMode()}');
  });

  it('reports memory saves as EPHEMERAL and binds the same affordance in App', () => {
    expect(saveAffordance(storageModeFromBoot(memoryBoot)).label).toBe('EPHEMERAL');
    expect(saveAffordance(storageModeFromBoot(memoryBoot)).ephemeral).toBe(true);
    expect(saveAffordance(storageModeFromBoot(memoryBoot)).label).not.toBe('Saved');
    expect(appSource).toContain('saveAffordance(storageMode())');
  });
});
