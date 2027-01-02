import { detectCapabilities } from '@riftydev/runtime-js/env/capabilities';
import {
  type TerminalHistoryMode,
  type TerminalHistoryRecord,
  addTerminalHistoryRecord,
} from '@riftydev/terminal/history';
import type { Diagnostic } from '@riftydev/ts-language-service/lsp-types';
import { DEFAULT_PUBLIC_PROJECT_ROOT, type ProjectTerminalSnapshot } from '@riftydev/workbench';
import type {
  PlaygroundPreview,
  PlaygroundProjectPlan,
  PlaygroundScmSnapshot,
  PlaygroundScmSupportedChange,
  PlaygroundWorkbench,
} from '@riftydev/workbench/playground';
import type * as monaco from 'monaco-editor';
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { type BootResult, isCrossOriginIsolated, swErrorBannerMessage } from '../boot.ts';
import { BottomPanel } from '../components/BottomPanel.tsx';
import { CapabilitiesPanel } from '../components/CapabilitiesPanel.tsx';
import { CommandPalette, type PaletteItem } from '../components/CommandPalette.tsx';
import { DegradedBanner } from '../components/DegradedBanner.tsx';
import { EditorPane } from '../components/EditorPane.tsx';
import { FileExplorer, type FileExplorerMutations } from '../components/FileExplorer.tsx';
import { Launcher } from '../components/Launcher.tsx';
import { PreviewPanel, type PreviewPanelTarget } from '../components/PreviewPanel.tsx';
import { ProjectDialogs } from '../components/ProjectDialogs.tsx';
import type { RowAction } from '../components/ProjectsTab.tsx';
import { ScmPanel } from '../components/ScmPanel.tsx';
import { StatusBar } from '../components/StatusBar.tsx';
import type { TerminalDims } from '../components/TerminalPanel.tsx';
import { waitForTerminalPanel, warmTerminalPanel } from '../components/TerminalSlot.tsx';
import type { EditorApi, EditorOpenFileOptions } from '../components/editor-host-core.ts';
import { type EditorTabState, createEditorTabState } from '../components/editor-tab-state.ts';
import { Icon } from '../components/icons.tsx';
import { DELETE_GRACE_MS } from '../glue/app-project-store.ts';
import { resetBrowserSandboxState } from '../glue/browser-sandbox-reset.ts';
import { browserLocalStorage } from '../glue/browser-storage.ts';
import { copyToClipboard } from '../glue/clipboard.ts';
import {
  degradedBannerVisible,
  saveAffordance,
  storageModeFromBoot,
  workspaceSaveMessage,
} from '../glue/degraded-storage.ts';
import { downloadBlob, projectFileName } from '../glue/download.ts';
import { initialEditorFilesForPreset } from '../glue/initial-editor-files.ts';
import { initialLauncherTab, loadLauncherTab, saveLauncherTab } from '../glue/launcher-prefs.ts';
import { type SwitchDialog, createPageStore } from '../glue/page-store.ts';
import {
  fetchPresetLock,
  parsePresetDeepLink,
  withoutPresetDeepLink,
} from '../glue/preset-deep-link.ts';
import {
  hasPersistedProjectHint,
  reconcileProjectChoiceOnBoot,
  recordProjectPresenceHint,
  shouldOpenInstantProjectChoice,
} from '../glue/project-boot-policy.ts';
import { scratchDisplayName } from '../glue/project-display-name.ts';
import type { ActiveId } from '../glue/project-index.ts';
import { withProjectOpenProgress } from '../glue/project-open-progress.ts';
import type { ScmResourceRow } from '../glue/scm-status.ts';
import type { StarterGroup } from '../glue/starter.ts';
import { pathFromTerminalFileLink } from '../glue/terminal-links.ts';
import type { TerminalPersistence } from '../glue/terminal-persistence.ts';
import { createTsDiagnosticsSync } from '../glue/ts-diagnostics-sync.ts';
import {
  clearTsLsInitDiagnostics,
  shouldPublishTsLsInitDiagnostic,
  upsertTsLsInitDiagnostic,
} from '../glue/ts-ls-init-diagnostic.ts';
import { lspToMonacoMarkers } from '../glue/ts-ls-monaco-markers.ts';
import type { TsLanguageServiceProvidersHandle } from '../glue/ts-ls-monaco-providers.ts';
import { createEditorOpQueue } from '../orchestration/editor-op-queue.ts';
import { DEFAULT_PRESET, PRESETS, type Preset } from '../presets.ts';
import { resolveProjectSpec } from '../templates/registry.ts';
import {
  type PlaygroundAppProjectContext,
  type PlaygroundAppRuntime,
  createPlaygroundAppRuntime,
} from './playground-app-runtime.ts';
import { rebindAfterPlaygroundTransitionFailure } from './playground-app-transition-recovery.ts';
import { createPlaygroundAppWorkbenchOwnership } from './playground-app-workbench-ownership.ts';
import { catalogIndex } from './playground-catalog-view.ts';
import { ChatPanelSlot } from './playground-chat-slot.tsx';
import { createDelayedCatalogDelete } from './playground-delete-policy.ts';
import { bindPlaygroundEditorOwner } from './playground-editor-owner.ts';
import { warmEditorStack } from './playground-editor-warmup.ts';
import { PlaygroundHeader } from './playground-header.tsx';
import { PlaygroundHealthBanner, createPlaygroundHealthUi } from './playground-health-ui.tsx';
import {
  archiveItems,
  panelItems,
  previewAction,
  projectChooserItem,
  projectFileItems,
  projectItems,
  starterItems,
} from './playground-palette.ts';
import { planFor, presetForId } from './playground-project-plan.ts';
import {
  type PlaygroundDocumentWriter,
  type PlaygroundProjectMirror,
  createPlaygroundDocumentWriter,
  createPlaygroundFileMutations,
  createPlaygroundProjectMirror,
  decodeProjectText,
  preparePlaygroundOwnerByteOperation,
  readPlaygroundEditorRemoteFile,
  readPlaygroundGitOriginalText,
} from './playground-project-view.ts';
import { savePlaygroundSession } from './playground-save.ts';
import { playgroundScmDiffPresentation } from './playground-scm-diff-presentation.ts';
import { createSidebarTogglePaletteItem } from './playground-sidebar-recovery.tsx';
import { selectPlaygroundSidebarView } from './playground-sidebar-view.ts';
import { type PlaygroundTerminalUi, createPlaygroundTerminalUi } from './playground-terminal-ui.ts';
import type { TerminalSessionSnapshot } from './playground-terminal-ui.ts';
import { createPlaygroundStoreToastDismissal } from './playground-toast-policy.ts';
import type { PlaygroundTsDevHooksHandle } from './playground-ts-dev-hooks.ts';
import {
  PlaygroundWorkspace,
  TerminalToggle,
  WorkspaceNavigation,
  WorkspaceViews,
} from './playground-workspace.tsx';
import { useLayout } from './useLayout.ts';
import { useMode } from './useMode.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface BoundProject {
  readonly editorContextKey: string;
  readonly context: PlaygroundAppProjectContext;
  readonly mirror: PlaygroundProjectMirror;
  readonly documents: PlaygroundDocumentWriter;
  readonly editorTabs: EditorTabState;
  readonly terminal: PlaygroundTerminalUi;
  readonly typescriptBootReady: Promise<void>;
  readonly mutations: FileExplorerMutations;
  readonly unsubscribeScm: () => void;
  readonly unsubscribePreviews: () => void;
  readonly unsubscribeTerminal: () => void;
}

export interface AppProps {
  readonly boot: BootResult;
  readonly terminalPersistence: TerminalPersistence;
  readonly workbench: PlaygroundWorkbench;
}

export function App(props: AppProps) {
  const capabilities = detectCapabilities();
  const machine = useMode({});
  const initialStorageMode = storageModeFromBoot(props.boot);
  const [storageMode, setStorageMode] = createSignal<'opfs' | 'memory'>(initialStorageMode);
  const [swBannerDismissed, setSwBannerDismissed] = createSignal(false);
  const [bannerDismissed, setBannerDismissed] = createSignal(false);
  const [newFile, setNewFile] = createSignal<() => void>();
  const [activeFile, setActiveFile] = createSignal('');
  const [activeLang, setActiveLang] = createSignal('plaintext');
  const [toast, setToast] = createSignal<{ message: string; tone: 'error' | 'success' } | null>(
    null,
  );
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [paletteData, setPaletteData] = createSignal<readonly PaletteItem[]>([]);
  const [projectBusy, setProjectBusy] = createSignal(false);
  const [instantPrepareLabel, setInstantPrepareLabel] = createSignal<string>();
  const [instantPersistence, setInstantPersistence] = createSignal<{
    readonly persisted: number;
    readonly total: number;
  }>();
  const [workbenchReady, setWorkbenchReady] = createSignal(false);
  const [bound, setBound] = createSignal<BoundProject>();
  // An in-place save briefly unbinds the editor, but the chooser stays in its current mode.
  const firstRun = createMemo<boolean>((was) => (projectBusy() ? was : !bound()), true);
  const [agentPreview, setAgentPreview] = createSignal<PreviewPanelTarget>();
  const [sessions, setSessions] = createSignal<readonly TerminalSessionSnapshot[]>([]);
  const [activeSessionId, setActiveSessionId] = createSignal('');
  const [terminalFocus, setTerminalFocus] = createSignal<{ focusId: string }>();
  const [terminalHistory, setTerminalHistory] = createSignal<readonly TerminalHistoryRecord[]>(
    props.terminalPersistence.initialHistory,
  );
  const [diagnostics, setDiagnostics] = createSignal<ReadonlyMap<string, readonly Diagnostic[]>>(
    new Map(),
  );
  const [scmSnapshot, setScmSnapshot] = createSignal<PlaygroundScmSnapshot>({
    history: [],
    changes: [],
  });
  const [previewPorts, setPreviewPorts] = createSignal<readonly PlaygroundPreview[]>([]);
  const [shownPreview, setShownPreview] = createSignal<string>();
  const [runState, setRunState] = createSignal<'stopped' | 'starting' | 'running'>('stopped');
  const [lastProjectExit, setLastProjectExit] = createSignal<number>();
  const isCli = () => bound()?.context.plan.kind === 'node-cli';
  const layout = useLayout(hasPreview, () => !!bound(), isCli);
  const { chatOpen, toggleChat } = layout;
  const [saveName, setSaveName] = createSignal('');
  const [renameName, setRenameName] = createSignal('');
  const [pendingSwitch, setPendingSwitch] = createSignal<SwitchDialog | null>(null);
  const healthUi = createPlaygroundHealthUi();

  const store = createPageStore();
  store.setStorage(initialStorageMode);
  const workspaceAtRisk = (): boolean => store.dirty() || healthUi.persistenceAtRisk();
  const workbenchUnavailable = (): boolean =>
    healthUi.issues().some((issue) => issue.kind === 'unavailable' || issue.kind === 'fatal');
  const storeToastDismissal = createPlaygroundStoreToastDismissal((expected) => {
    if (store.toast() === expected) store.setToast(null);
  });
  createEffect(() => storeToastDismissal.update(store.toast()));
  const presetDeepLink = parsePresetDeepLink(globalThis.location?.search ?? '');
  const deepLinkStarterId = PRESETS.some((preset) => preset.id === presetDeepLink.presetId)
    ? presetDeepLink.presetId
    : undefined;
  if (presetDeepLink.presetId !== undefined && deepLinkStarterId === undefined) {
    console.warn(`[rifty] unknown preset ${JSON.stringify(presetDeepLink.presetId)}`);
  }

  let runtime: PlaygroundAppRuntime | null = null;
  let editorContextId = 0;
  let latestTerminalState: ProjectTerminalSnapshot = Object.freeze({
    cwd: '/',
    env: Object.freeze({}),
  });
  const workbenchOwnership = createPlaygroundAppWorkbenchOwnership(props.workbench);
  let unsubscribeCatalog: (() => void) | null = null;
  let catalogChoiceReconciled = false;
  let initialization: Promise<void> | null = null;
  let editorApi: EditorApi | undefined;
  const editorOpQueue = createEditorOpQueue<EditorApi>();
  let editorDocumentUnsubscribe: (() => void) | null = null;
  let diagnosticSync: ReturnType<
    typeof createTsDiagnosticsSync<Diagnostic, monaco.editor.IMarkerData>
  > | null = null;
  let providerHandle: TsLanguageServiceProvidersHandle | null = null;
  let tsDevHooks: PlaygroundTsDevHooksHandle | null = null;
  let editorBindingEpoch = 0;
  let hiddenDeleteId: string | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const terminalWriters = new Map<string, (chunk: string, stream?: 'stdout' | 'stderr') => void>();

  function flashToast(message: string, tone: 'error' | 'success'): void {
    setToast({ message, tone });
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setToast(null), tone === 'success' ? 2200 : 4200);
  }

  const flashError = (message: string) => flashToast(message, 'error');

  function currentRuntime(): PlaygroundAppRuntime {
    if (runtime === null) throw new Error('Playground Workbench is not ready');
    return runtime;
  }

  function projectAdmissionBlocked(): boolean {
    return !workbenchReady() || projectBusy() || workbenchUnavailable();
  }

  function effectiveRunState(): 'stopped' | 'starting' | 'running' {
    return previewPorts().length > 0 ? 'running' : runState();
  }

  function terminalSession(project: BoundProject, id: string): TerminalSessionSnapshot {
    const session = project.terminal.sessions().find((candidate) => candidate.id === id);
    if (session === undefined) throw new Error(`Unknown terminal ${id}`);
    return session;
  }

  /** Sole failure report of a session's run or stop: a tab the user closed hung up, no failure. */
  function flashSessionError(project: BoundProject, id: string, message: string): void {
    if (bound() !== project) return;
    if (project.terminal.isOpen(id)) flashError(message);
    else console.warn(`[playground] terminal ${id} hung up: ${message}`);
  }

  function persistTerminalSession(project: BoundProject, id: string): void {
    if (!project.terminal.isOpen(id)) return; // its state went with the tab
    const { cwd, env } = terminalSession(project, id);
    latestTerminalState = Object.freeze({ cwd, env: Object.freeze({ ...env }) });
    void props.terminalPersistence.saveState(latestTerminalState);
  }

  function activeStarterId(): string {
    const current = bound()?.context.plan.starterId;
    if (current !== undefined) return current;
    if (store.activeId() === 'scratch') return store.scratch()?.starter ?? DEFAULT_PRESET.id;
    return (
      store.projects().find((project) => project.id === store.activeId())?.starter ??
      DEFAULT_PRESET.id
    );
  }

  function activePlan(): PlaygroundProjectPlan | null {
    const snapshot = runtime?.catalog.snapshot();
    if (snapshot === undefined || snapshot.active === null) return null;
    const active = snapshot.active;
    if (active.kind === 'scratch') {
      if (snapshot.scratch === null) throw new Error('Active Scratch has no catalog record');
      return planFor('scratch', snapshot.scratch.starterId);
    }
    const project = snapshot.projects.find((candidate) => candidate.id === active.id);
    if (project === undefined) throw new Error(`Active project ${active.id} is missing`);
    return planFor(project.id, project.starterId);
  }

  function planForTarget(id: ActiveId): PlaygroundProjectPlan {
    const snapshot = currentRuntime().catalog.snapshot();
    if (id === 'scratch') {
      if (snapshot.scratch === null) throw new Error('Scratch does not exist');
      return planFor('scratch', snapshot.scratch.starterId);
    }
    const project = snapshot.projects.find((candidate) => candidate.id === id);
    if (project === undefined) throw new Error(`Project ${id} does not exist`);
    return planFor(id, project.starterId);
  }

  const activeGlyph = () => glyphFor(activeStarterId());

  function glyphFor(starterId: string) {
    const preset = presetForId(starterId);
    const spec = resolveProjectSpec(preset.templateId ?? 'vite');
    return {
      text:
        preset.glyph?.text ??
        (spec.runtime === 'node-server' ? 'N' : spec.runtime === 'node-cli' ? 'CLI' : 'JS'),
      color: preset.glyph?.color ?? '#c7f05a',
      label: preset.label,
      port: spec.defaultPort,
    };
  }

  function activeName(): string {
    const current = bound()?.context.plan;
    if (current?.id === 'scratch') return scratchDisplayName(activeGlyph().label);
    if (current !== undefined) {
      return store.projects().find((project) => project.id === current.id)?.name ?? current.id;
    }
    return 'Choose project';
  }

  const gitStatus = createMemo<ReadonlyMap<string, string>>(() => {
    const map = new Map<string, string>();
    for (const change of scmSnapshot().changes) {
      if ('code' in change) map.set(change.path, change.code);
    }
    return map;
  });

  function releaseEditorBinding(): void {
    editorBindingEpoch += 1;
    editorDocumentUnsubscribe?.();
    editorDocumentUnsubscribe = null;
    diagnosticSync?.dispose();
    diagnosticSync = null;
    tsDevHooks?.dispose();
    tsDevHooks = null;
    providerHandle?.dispose();
    providerHandle = null;
    editorApi = undefined;
    setDiagnostics(new Map());
  }

  function unbindEditor(): void {
    releaseEditorBinding();
    editorOpQueue.discardStale(false, '');
  }

  function bindEditor(api: EditorApi, project: BoundProject): void {
    if (bound() !== project) return;
    releaseEditorBinding();
    editorApi = api;
    const epoch = editorBindingEpoch;
    const isCurrent = (): boolean => !disposed && epoch === editorBindingEpoch && editorApi === api;
    const spec = resolveProjectSpec(project.context.plan.templateId);
    const clearTypeScriptInitFailure = (): void => {
      if (!isCurrent()) return;
      setDiagnostics((previous) => clearTsLsInitDiagnostics(new Map(previous)));
    };
    const reportTypeScriptFailure = (message: string): void => {
      if (!isCurrent()) return;
      setDiagnostics((previous) => {
        const next = new Map(previous);
        return shouldPublishTsLsInitDiagnostic(spec, message)
          ? upsertTsLsInitDiagnostic(next, '/', message)
          : clearTsLsInitDiagnostics(next);
      });
      console.warn('[typescript]', message);
    };
    const sync = createTsDiagnosticsSync({
      client: project.context.tools.typescript,
      debounceMs: 120,
      isSupportedPath: (path) => /\.(?:[cm]?[jt]sx?)$/.test(path),
      setMarkers: (path, markers) => api.setMarkers(path, [...markers]),
      setDiagnostics: (update) => setDiagnostics((previous) => update(new Map(previous))),
      toMarkers: lspToMonacoMarkers,
      beforeRequest: () => project.typescriptBootReady,
      warn: reportTypeScriptFailure,
    });
    let providerReady: Promise<void> = project.typescriptBootReady;
    const reinitialize = (): Promise<boolean> => {
      const run = providerReady
        .then(async () => {
          await project.context.tools.typescript.reinitialize();
          if (!isCurrent()) return false;
          clearTypeScriptInitFailure();
          await sync.reopenOpenDocuments();
          return isCurrent();
        })
        .catch((error: unknown) => {
          reportTypeScriptFailure(errorMessage(error));
          return false;
        });
      providerReady = run.then(() => undefined);
      return run;
    };
    diagnosticSync = sync;
    editorDocumentUnsubscribe = bindPlaygroundEditorOwner({
      api,
      files: project.context.session.files,
      mirror: project.mirror,
      documents: project.documents,
      isCurrent,
      onDocument: sync.handleDocument,
      onError: flashError,
    });
    editorOpQueue.flush(api, project.editorContextKey);
    void Promise.all([
      import('../glue/ts-ls-monaco-providers.ts'),
      import('./playground-ts-dev-hooks.ts'),
    ]).then(([{ registerTsLanguageServiceProviders }, { installPlaygroundTsDevHooks }]) => {
      if (!isCurrent()) return;
      const providers = registerTsLanguageServiceProviders(project.context.tools.typescript, api, {
        beforeRequest: () => providerReady,
      });
      providerHandle = providers;
      tsDevHooks = installPlaygroundTsDevHooks({
        api,
        providers,
        reinitialize,
      });
    });
  }

  function withProjectEditor(
    project: BoundProject,
    wanted: () => boolean,
    operation: (api: EditorApi) => void,
  ): void {
    if (bound() !== project) return;
    editorOpQueue.runOrQueue(editorApi, true, project.editorContextKey, (api) => {
      if (wanted()) operation(api);
    });
  }

  async function openEditorFile(path: string, options?: EditorOpenFileOptions): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    layout.revealEditor();
    const wanted = project.editorTabs.later();
    try {
      project.mirror.admitFile(
        await project.documents.open(path, {
          fresh: !editorApi?.openPathsUnder(path).includes(path),
        }),
      );
      if (wanted()) project.editorTabs.openFile(path, options);
    } catch (error) {
      if (bound() === project) flashError(`Open failed: ${errorMessage(error)}`);
    }
  }

  async function saveActiveProject(): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    const api = editorApi;
    await savePlaygroundSession({
      flushPendingEditorWrites: () => api?.flushPendingWrites() ?? Promise.resolve(),
      flushOwnerDurability: () => project.context.tools.awaitDurability(),
      isCurrent: () => bound() === project,
      reportSaved: () => flashToast(workspaceSaveMessage(storageMode()), 'success'),
      reportFailure: (error) => flashError(`Save failed: ${errorMessage(error)}`),
    });
  }

  async function disposeBound(): Promise<void> {
    healthUi.bindSession(undefined);
    const project = bound();
    if (project === undefined) return;
    await project.editorTabs.flushPendingWrites();
    await project.documents.closeAll();
    project.editorTabs.release();
    unbindEditor();
    layout.restore();
    layout.closeDrawer();
    setBound(undefined);
    project.unsubscribeScm();
    project.unsubscribePreviews();
    project.unsubscribeTerminal();
    terminalWriters.clear();
    setSessions([]);
    await project.terminal.dispose();
    project.mirror.dispose();
    setTerminalFocus(undefined);
    setActiveSessionId('');
    setScmSnapshot({ history: [], changes: [] });
    setPreviewPorts([]);
    setRunState('stopped');
  }

  function startProject(project: BoundProject, releaseBoot?: () => void) {
    const plan = project.context.plan;
    const run = project.terminal.startProject(
      undefined,
      plan.kind === 'node-cli'
        ? { kind: 'node-cli', displayName: presetForId(plan.starterId).label }
        : undefined,
    );
    setRunState('starting');
    setLastProjectExit(undefined);
    persistTerminalSession(project, run.id);
    void run.ready.then(
      () => {
        releaseBoot?.();
        if (bound() === project) setRunState('running');
      },
      (error: unknown) => {
        releaseBoot?.();
        if (run.stoppedDuringStartup(error)) return;
        flashSessionError(project, run.id, `Project start failed: ${errorMessage(error)}`);
      },
    );
    void run.exited
      .then(undefined, (error: unknown) => `Project process failed: ${errorMessage(error)}`)
      .then((result) => {
        if (bound() !== project) return;
        persistTerminalSession(project, run.id);
        if (typeof result === 'string') flashSessionError(project, run.id, result);
        else setLastProjectExit(result.code ?? undefined);
        setRunState('stopped');
      });
    return run.id;
  }

  const primaryTab = () => sessions().find((tab) => tab.id === bound()?.terminal.projectTabId());
  // A published server can outlive failed readiness. Only the primary run is ours to stop.
  const showStop = () => runState() !== 'stopped' && !projectBusy() && !isCli();
  const showRun = () => !!primaryTab() && effectiveRunState() === 'stopped' && !projectBusy();
  const cannotRun = () =>
    !showRun() || projectAdmissionBlocked() || primaryTab()?.status !== 'idle';

  async function rerunProject() {
    const project = bound();
    if (!project || cannotRun()) return;
    try {
      await project.editorTabs.flushPendingWrites();
      if (bound() !== project || cannotRun()) return;
      const id = startProject(project);
      layout.revealTerminal();
      setTerminalFocus({ focusId: id });
    } catch (error) {
      if (bound() === project) flashError(`Could not run project: ${errorMessage(error)}`);
    }
  }

  async function bindProject(context: PlaygroundAppProjectContext): Promise<BoundProject> {
    warmEditorStack();
    const mirror = createPlaygroundProjectMirror(context.session.files);
    const documents = createPlaygroundDocumentWriter(context.session.documents);
    try {
      // Bind first-write CAS to the same Document capture as the editor bytes.
      await Promise.all(
        mirror.filePaths().map(async (path) => mirror.admitFile(await documents.open(path))),
      );
      const terminal = createPlaygroundTerminalUi(context.session);
      const unsubscribeScm = context.tools.scm.subscribe(setScmSnapshot);
      const unsubscribePreviews = context.tools.previews.subscribe(setPreviewPorts);
      const unsubscribeTerminal = terminal.subscribe((next) => {
        setSessions(next);
        const selected = terminal.activeSessionId();
        setActiveSessionId(
          next.some((session) => session.id === selected) ? selected : (next[0]?.id ?? ''),
        );
      });
      healthUi.bindSession(context.tools.health);
      const editorTabs = createEditorTabState(
        initialEditorFilesForPreset(presetForId(context.plan.starterId), '/'),
        '/',
        mirror,
      );
      const mutations = createPlaygroundFileMutations(context.session.files, mirror, (paths) =>
        preparePlaygroundOwnerByteOperation({
          editor: editorTabs,
          documents,
          replacePaths: paths,
        }),
      );
      let releaseTypeScriptBoot!: () => void;
      const typescriptBootReady = new Promise<void>((resolve) => {
        releaseTypeScriptBoot = resolve;
      });
      const project: BoundProject = {
        editorContextKey: `${context.plan.id}\0${String(++editorContextId)}`,
        context,
        mirror,
        documents,
        editorTabs,
        terminal,
        typescriptBootReady,
        mutations,
        unsubscribeScm,
        unsubscribePreviews,
        unsubscribeTerminal,
      };
      const preset = presetForId(context.plan.starterId);
      await machine.loadPreset(preset);
      setBound(() => project);
      startProject(project, releaseTypeScriptBoot);
      return project;
    } catch (error) {
      healthUi.bindSession(undefined);
      mirror.dispose();
      try {
        await documents.closeAll();
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          'Playground project binding and document cleanup failed',
        );
      }
      throw error;
    }
  }

  async function transition(
    operation: (app: PlaygroundAppRuntime) => Promise<PlaygroundAppProjectContext | null>,
    instantPreset?: Preset,
  ): Promise<PlaygroundAppProjectContext | null> {
    if (!workbenchReady()) throw new Error('Playground Workbench is not ready');
    if (projectBusy()) throw new Error('Project transition is already running');
    const app = currentRuntime();
    setProjectBusy(true);
    void warmTerminalPanel();
    const work = (async () => {
      await disposeBound();
      let context: PlaygroundAppProjectContext | null;
      try {
        context = await operation(app);
      } catch (error) {
        const restored = runtime?.current() ?? null;
        return rebindAfterPlaygroundTransitionFailure(error, restored, async (context) => {
          const project = await bindProject(context);
          await project.typescriptBootReady;
        });
      }
      if (context !== null) await bindProject(context);
      return context;
    })();
    try {
      return await withProjectOpenProgress(work, {
        health: props.workbench.health,
        label: instantPreset?.setup === 'instant' ? instantPreset.label : undefined,
        setLabel: setInstantPrepareLabel,
        setPersistence: setInstantPersistence,
      });
    } finally {
      setProjectBusy(false);
    }
  }

  async function createScratch(starterId: string, lock?: string): Promise<void> {
    try {
      // Opened as is: the owner's createScratch replaces it once the starter's own files changed.
      const keep = store.dirty() && store.scratch()?.starter === starterId;
      if (keep && bound()?.context.plan.id === 'scratch') {
        store.closeLauncher();
        return;
      }
      const preset = presetForId(starterId);
      const plan = await scratchPlan(starterId, lock);
      await transition(
        (app) =>
          keep ? app.activate(plan) : app.createScratch(plan, { preserveDirtySameStarter: true }),
        preset,
      );
      if (lock !== undefined) history.replaceState(null, '', withoutPresetDeepLink(location.href));
      store.closeLauncher();
      if (!keep) flashToast(`New scratch from ${preset.label}`, 'success');
    } catch (error) {
      flashError(`Starter open failed: ${errorMessage(error)}`);
    }
  }

  async function scratchPlan(starterId: string, lock?: string): Promise<PlaygroundProjectPlan> {
    const lockfile = lock === undefined ? lock : await fetchPresetLock(lock, location, fetch);
    return planFor('scratch', starterId, lockfile);
  }

  async function activateTarget(id: ActiveId): Promise<void> {
    try {
      if (bound()?.context.plan.id === id) {
        store.closeLauncher();
        return;
      }
      const plan = planForTarget(id);
      await transition((app) => app.activate(plan), presetForId(plan.starterId));
      store.closeLauncher();
    } catch (error) {
      flashError(`Project switch failed: ${errorMessage(error)}`);
    }
  }

  async function initialize(): Promise<void> {
    const workbench = props.workbench;
    if (disposed) {
      await workbenchOwnership.close();
      return;
    }
    healthUi.bindWorkbench(workbench.health);
    latestTerminalState = workbench.playground.restoreTerminalState({
      format:
        props.terminalPersistence.initialStateSource === 'legacy-absolute'
          ? 'legacy-workspace-absolute'
          : 'project-rooted',
      state: props.terminalPersistence.initialState,
    });
    runtime = workbenchOwnership.createRuntime((admittedWorkbench) =>
      createPlaygroundAppRuntime(admittedWorkbench, {
        terminalState: () => latestTerminalState,
      }),
    );
    setStorageMode(workbench.snapshot().storage.backend === 'opfs' ? 'opfs' : 'memory');
    store.setStorage(workbench.snapshot().storage.backend === 'opfs' ? 'opfs' : 'memory');
    unsubscribeCatalog = runtime.catalog.subscribe((snapshot) => {
      const index = catalogIndex(snapshot, hiddenDeleteId);
      store.hydrateIndex(index);
      if (!catalogChoiceReconciled) {
        catalogChoiceReconciled = true;
        reconcileProjectChoiceOnBoot(index, {
          openStarterChoice() {
            store.setLauncherTab('starters');
            store.openLauncher();
          },
          closeProjectChoice: store.closeLauncher,
        });
      } else {
        recordProjectPresenceHint(index);
      }
    });
    setWorkbenchReady(true);
    if (deepLinkStarterId !== undefined) {
      const lock = presetDeepLink.lock;
      await leaveScratch({ kind: 'switch', pendingStarter: deepLinkStarterId, lock });
      if (bound() === undefined) store.openLauncher(); // declined or failed: choose there
      return;
    }
    const plan = activePlan();
    if (plan === null) {
      store.setLauncherTab('starters');
      store.openLauncher();
      return;
    }
    try {
      await transition((app) => app.openActive(plan), presetForId(plan.starterId));
    } catch (error) {
      flashError(`Project reopen failed: ${errorMessage(error)}`);
      store.openLauncher();
    }
  }

  function startWorkbench(): void {
    if (initialization !== null) return;
    healthUi.beginBoot();
    setWorkbenchReady(false);
    catalogChoiceReconciled = false;
    const attempt = initialize().catch(async (error: unknown) => {
      setWorkbenchReady(false);
      unsubscribeCatalog?.();
      unsubscribeCatalog = null;
      let trigger = error;
      try {
        await disposeBound();
      } catch (bindingCleanupFailure) {
        trigger = new AggregateError(
          [error, bindingCleanupFailure],
          'Playground App initialization and binding cleanup failed',
        );
      }
      runtime = null;
      try {
        await workbenchOwnership.fail(trigger);
      } catch (failure) {
        healthUi.bootFailed(failure);
        console.error('[playground] Workbench initialization failed', failure);
      }
    });
    initialization = attempt.finally(() => {
      initialization = null;
    });
  }

  function recoverWorkbench(scope: 'scm' | 'preview' | 'persistence'): void {
    void healthUi
      .recover(scope)
      .catch((error: unknown) => flashError(`${scope} recovery failed: ${errorMessage(error)}`));
  }

  function reloadWorkbench(): void {
    if (runtime === null || healthUi.boot().kind === 'boot-failed') {
      globalThis.location?.reload();
      return;
    }
    void runtime.workbench.health
      .recover('reload')
      .catch((error: unknown) => flashError(`Reload failed: ${errorMessage(error)}`));
  }

  async function share(): Promise<void> {
    const copied = await copyToClipboard(globalThis.location?.href ?? '');
    flashToast(
      copied ? 'Link copied — opens this playground' : 'Could not copy the link to the clipboard',
      copied ? 'success' : 'error',
    );
  }

  function openLauncher(): void {
    layout.closeDrawer();
    store.setQ('');
    store.setCat(null);
    store.setLauncherTab(
      initialLauncherTab(store.projects().length, loadLauncherTab(browserLocalStorage())),
    );
    store.openLauncher();
  }

  function closeLauncher(): void {
    if (bound() !== undefined) store.closeLauncher();
  }

  /** The one way off a dirty scratch, bound or not (ADR-0165 §9); same-starter re-pick keeps it. */
  async function leaveScratch(next: SwitchDialog, confirmed = false): Promise<void> {
    const keeps = next.pendingId === 'scratch' || next.pendingStarter === store.scratch()?.starter;
    if (store.dirty() && !keeps && !confirmed) store.openDialog(next);
    else if (next.pendingStarter !== undefined) await createScratch(next.pendingStarter, next.lock);
    else if (next.pendingId !== undefined) await activateTarget(next.pendingId);
  }
  const onPickStarter = (pendingStarter: string) =>
    void leaveScratch({ kind: 'switch', pendingStarter });
  const onLauncherSwitch = (pendingId: ActiveId) =>
    void leaveScratch({ kind: 'switch', pendingId });

  function openSaveDialog(): void {
    const label = presetForId(activeStarterId()).label;
    const defaultName = `${label} project`;
    setSaveName(defaultName);
    store.openDialog({ kind: 'save', defaultName });
  }

  async function confirmSave(): Promise<void> {
    const name = saveName().trim();
    // Owner-side: the scratch need not be open (a failed reopen keeps it saveable).
    if (name.length === 0 || store.activeId() !== 'scratch') return;
    const id = `project-${globalThis.crypto.randomUUID()}`;
    let saved = false;
    try {
      const plan = planFor(id, activeStarterId());
      const pending = pendingSwitch();
      const target =
        pending?.pendingId === undefined ? undefined : planForTarget(pending.pendingId);
      const nextStarter = target?.starterId ?? pending?.pendingStarter;
      // Only the final destination should mount an editor and start its project.
      await transition(
        async (app) => {
          const context = await app.saveScratch(plan, name).catch((error: unknown) => {
            // It opens what it saved: a scratch that failed to reopen fails again, yet is saved.
            saved = app.catalog.snapshot().projects.some((project) => project.id === id);
            if (!saved || nextStarter === undefined) throw error;
            return null;
          });
          saved = true;
          store.setDialog(null);
          setPendingSwitch(null);
          if (nextStarter === undefined) return context;
          if (target) return app.activate(target);
          return app.createScratch(await scratchPlan(nextStarter, pending?.lock));
        },
        nextStarter === undefined ? undefined : presetForId(nextStarter),
      );
      if (pending?.lock !== undefined)
        history.replaceState(null, '', withoutPresetDeepLink(location.href));
      if (pending) store.closeLauncher();
      flashToast(
        saveAffordance(storageMode()).ephemeral
          ? `Saved ${name} for this session`
          : `Saved ${name}`,
        'success',
      );
    } catch (error) {
      if (saved) store.setDialog(null);
      flashError(
        `${saved ? 'Saved, but project open failed' : 'Save failed'}: ${errorMessage(error)}`,
      );
    }
  }

  async function confirmRename(): Promise<void> {
    const dialog = store.dialog();
    const name = renameName().trim();
    if (dialog?.kind !== 'rename' || name.length === 0) return;
    setProjectBusy(true);
    try {
      await currentRuntime().rename(dialog.id, name);
      store.setDialog(null);
      flashToast(`Renamed to ${name}`, 'success');
    } catch (error) {
      flashError(`Rename failed: ${errorMessage(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }

  async function confirmReset(): Promise<void> {
    const dialog = store.dialog();
    if (dialog?.kind !== 'reset') return;
    try {
      const plan = planForTarget(dialog.id);
      await transition((app) => app.reset(plan), presetForId(plan.starterId));
      store.setDialog(null);
      flashToast('Reset to starter', 'success');
    } catch (error) {
      flashError(`Reset failed: ${errorMessage(error)}`);
    }
  }

  const deletePolicy = createDelayedCatalogDelete({
    delayMs: DELETE_GRACE_MS,
    deleteProject: async (id) => void (await transition((app) => app.delete(id))),
    onCommitted() {
      hiddenDeleteId = undefined;
      store.hydrateIndex(catalogIndex(currentRuntime().catalog.snapshot()));
      if (bound() === undefined) store.openLauncher();
    },
    onFailed(_id, error) {
      hiddenDeleteId = undefined;
      store.hydrateIndex(catalogIndex(currentRuntime().catalog.snapshot()));
      flashError(`Delete failed: ${errorMessage(error)}`);
    },
  });

  function confirmDelete(): void {
    const dialog = store.dialog();
    if (dialog?.kind !== 'delete') return;
    deletePolicy.schedule(dialog.id);
    hiddenDeleteId = dialog.id;
    store.confirmDelete();
  }

  function undoDelete(): void {
    if (deletePolicy.undo() === null) return;
    hiddenDeleteId = undefined;
    store.undoDelete();
    if (runtime !== null) store.hydrateIndex(catalogIndex(runtime.catalog.snapshot()));
  }

  function onMenuAction(id: string, action: RowAction): void {
    store.setMenuFor(null);
    if (action === 'export') {
      if (bound()?.context.plan.id === id) void exportArchive();
      return;
    }
    if (action === 'switch') {
      onLauncherSwitch(id);
      return;
    }
    const project = store.projects().find((candidate) => candidate.id === id);
    if (project === undefined) return;
    if (action === 'rename') {
      setRenameName(project.name);
      store.openDialog({ kind: 'rename', id, current: project.name });
    } else if (action === 'reset') store.openDialog({ kind: 'reset', id });
    else store.openDialog({ kind: 'delete', id });
  }

  function switchSaveThen(): void {
    const dialog = store.dialog();
    if (dialog?.kind !== 'switch') return;
    setPendingSwitch(dialog);
    openSaveDialog();
  }

  function switchDiscardThen(): void {
    const dialog = store.dialog();
    store.setDialog(null);
    if (dialog?.kind === 'switch') void leaveScratch(dialog, true);
  }

  async function resetBrowserSandbox(): Promise<void> {
    setProjectBusy(true);
    try {
      await disposeBound();
      unsubscribeCatalog?.();
      unsubscribeCatalog = null;
      await workbenchOwnership.close();
      runtime = null;
      const result = await resetBrowserSandboxState();
      if (result.failed.length > 0) {
        throw new Error(
          result.failed.map((failure) => `${failure.name}: ${failure.reason}`).join('; '),
        );
      }
      globalThis.location?.reload();
    } catch (error) {
      flashError(`Sandbox reset failed: ${errorMessage(error)}`);
      setProjectBusy(false);
    }
  }

  function scmChange(row: ScmResourceRow): PlaygroundScmSupportedChange {
    const area = row.side === 'index' ? 'staged' : 'working';
    const change = scmSnapshot().changes.find(
      (candidate): candidate is PlaygroundScmSupportedChange =>
        'code' in candidate &&
        candidate.path === row.path &&
        candidate.code === row.code &&
        candidate.area === area,
    );
    if (change === undefined) throw new Error(`SCM change ${row.path} is stale`);
    return change;
  }

  async function openScmDiff(change: PlaygroundScmSupportedChange): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    layout.revealEditor();
    const wanted = project.editorTabs.later();
    try {
      await editorApi?.flushPendingWrites();
      const diff = await project.context.tools.scm.diff(change);
      const shown = playgroundScmDiffPresentation(projectFileName(change.path), change, diff);
      withProjectEditor(project, wanted, (api) =>
        api.openTextDiff({
          id: `scm:${change.area}:${change.path}:${change.code}`,
          path: change.path,
          ...shown,
          original: decodeProjectText(
            `${diff.original.source}:${change.path}`,
            diff.original.bytes,
          ),
          modified: decodeProjectText(
            `${diff.modified.source}:${change.path}`,
            diff.modified.bytes,
          ),
        }),
      );
    } catch (error) {
      if (bound() === project) flashError(`Diff failed: ${errorMessage(error)}`);
    }
  }

  async function compareFiles(left: string, right: string): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    layout.revealEditor();
    const wanted = project.editorTabs.later();
    try {
      const [leftBytes, rightBytes] = await Promise.all([
        project.mirror.ensureFile(left),
        project.mirror.ensureFile(right),
      ]);
      withProjectEditor(project, wanted, (api) =>
        api.openTextDiff({
          id: `compare:${left}:${right}`,
          path: right,
          title: `${projectFileName(left)} ↔ ${projectFileName(right)}`,
          originalTitle: projectFileName(left),
          modifiedTitle: projectFileName(right),
          original: decodeProjectText(left, leftBytes),
          modified: decodeProjectText(right, rightBytes),
        }),
      );
    } catch (error) {
      if (bound() === project) flashError(`Compare failed: ${errorMessage(error)}`);
    }
  }

  async function compareWorkingFileWithHead(path: string): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    layout.revealEditor();
    const wanted = project.editorTabs.later();
    try {
      await editorApi?.flushPendingWrites();
      await project.context.tools.scm.refresh();
      withProjectEditor(project, wanted, (api) => api.openWorkingDiff({ path, ref: 'HEAD' }));
    } catch (error) {
      if (bound() === project) flashError(`Compare failed: ${errorMessage(error)}`);
    }
  }

  async function runScm(
    operation: () => Promise<void>,
    success?: string,
    replacePaths: readonly string[] = [],
  ): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    try {
      await preparePlaygroundOwnerByteOperation({
        editor: project.editorTabs,
        documents: project.documents,
        replacePaths,
      });
      await operation();
      if (success !== undefined) flashToast(success, 'success');
    } catch (error) {
      flashError(`Git operation failed: ${errorMessage(error)}`);
      throw error;
    }
  }

  async function downloadFile(path: string): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    try {
      const bytes = await project.mirror.ensureFile(path);
      downloadBlob(projectFileName(path), new Blob([Uint8Array.from(bytes)]));
    } catch (error) {
      flashError(`Download failed: ${errorMessage(error)}`);
    }
  }

  function archiveBlock(action: 'import' | 'export'): string | undefined {
    if (!bound() || projectAdmissionBlocked()) return 'Project unavailable';
    if (runState() === 'stopped' && previewPorts().length) return 'Stop the server in Terminal';
    if (action === 'export' || effectiveRunState() === 'stopped') return;
    return showStop() ? 'Stop project to import' : 'Wait for the project';
  }

  // The owner snapshots live files consistently (ADR-0667).
  const exportBlocked = () => !!archiveBlock('export');

  function checkArchive(project: BoundProject, action: 'import' | 'export') {
    if (bound() !== project || archiveBlock(action))
      throw new Error(`The workspace changed before ${action}`);
  }

  async function exportArchive(): Promise<void> {
    const project = bound();
    if (!project || exportBlocked()) return;
    try {
      await preparePlaygroundOwnerByteOperation({
        editor: project.editorTabs,
        documents: project.documents,
      });
      checkArchive(project, 'export');
      const json = await project.context.tools.archive.export();
      const filename = `${project.context.plan.id}.rifty.json`;
      downloadBlob(filename, new Blob([json], { type: 'application/json' }));
      flashToast(`Archive ready · ${filename}`, 'success');
    } catch (error) {
      flashError(`Archive export failed: ${errorMessage(error)}`);
    }
  }

  function chooseArchive(): void {
    const project = bound();
    if (!project || archiveBlock('import')) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file === undefined) return;
      void file
        .text()
        .then(async (json) => {
          checkArchive(project, 'import');
          await preparePlaygroundOwnerByteOperation({
            editor: project.editorTabs,
            documents: project.documents,
            replacePaths: ['/'],
          });
          checkArchive(project, 'import');
          await project.context.tools.archive.import(json);
          flashToast('Workspace archive imported', 'success');
        })
        .catch((error: unknown) => flashError(`Archive import failed: ${errorMessage(error)}`));
    });
    input.click();
  }

  function rememberHistory(record: TerminalHistoryRecord): void {
    const next = addTerminalHistoryRecord(terminalHistory(), record);
    setTerminalHistory(next);
    void props.terminalPersistence.saveHistory(next);
  }

  async function runTerminalLine(id: string, line: string, dims: TerminalDims): Promise<number> {
    const project = bound();
    if (project === undefined) return 1;
    const cwd = terminalSession(project, id).cwd;
    const startedMs = Date.now();
    let exitCode: number | undefined;
    try {
      exitCode = await project.terminal.runLine(id, line, { ...dims, stdinIsTTY: true });
      return exitCode;
    } catch (error) {
      terminalWriters.get(id)?.(`${errorMessage(error)}\n`, 'stderr');
      if (project.terminal.isOpen(id)) exitCode = 1; // a hung-up line has no status
      return 1;
    } finally {
      if (bound() === project) persistTerminalSession(project, id);
      if (line.trim().length > 0) {
        const finishedMs = Date.now();
        rememberHistory({
          command: line,
          cwd,
          mode: machine.mode() as TerminalHistoryMode,
          sessionId: id,
          startedAt: new Date(startedMs).toISOString(),
          finishedAt: new Date(finishedMs).toISOString(),
          durationMs: finishedMs - startedMs,
          ...(exitCode === undefined ? {} : { exitCode }),
        });
      }
    }
  }

  function createTerminal(): void {
    const project = bound();
    if (project === undefined) {
      flashError('Open a project before creating a terminal');
      return;
    }
    layout.revealTerminal();
    setTerminalFocus({ focusId: project.terminal.createSession().id });
  }

  async function stopPrimaryProject(): Promise<void> {
    const project = bound();
    if (project === undefined) return;
    const tab = project.terminal.projectTabId();
    try {
      await project.terminal.stopProject();
    } catch (error) {
      flashSessionError(project, tab, `Stop failed: ${errorMessage(error)}`);
    }
  }

  function openTerminalLink(uri: string): void {
    const path = pathFromTerminalFileLink(uri, DEFAULT_PUBLIC_PROJECT_ROOT);
    if (path !== null) void openEditorFile(path);
  }

  const activePreview = () => previewPorts().find(({ url }) => url === shownPreview());

  function hasPreview(): boolean {
    const plan = bound()?.context.plan;
    return previewPorts().length > 0 || (plan?.kind !== 'node-cli' && runState() === 'starting');
  }

  function openPreviewTab(url = activePreview()?.url): void {
    if (url === undefined) {
      flashError('Preview is still starting');
      return;
    }
    const popup = globalThis.window?.open('', '_blank');
    if (popup === null || popup === undefined) {
      flashError('Popup blocked — allow popups to open the preview');
      return;
    }
    popup.document.write(
      `<!doctype html><html><head><title>rifty preview</title><style>html,body,iframe{width:100%;height:100%;margin:0;border:0;background:#101218}</style></head><body><iframe src="${url.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe></body></html>`,
    );
    popup.document.close();
  }

  function selectSidebarView(view: 'explorer' | 'scm'): void {
    const project = bound();
    void selectPlaygroundSidebarView(view, {
      currentView: layout.view,
      sidebarCollapsed: layout.sidebarCollapsed,
      flushPendingWrites: async () => editorApi?.flushPendingWrites(),
      refreshScm: async () => bound() === project && project?.context.tools.scm.refresh(),
      selectView: (next) => bound() === project && layout.selectView(next),
    }).catch((error: unknown) => {
      if (bound() === project) flashError(`Could not open Git: ${errorMessage(error)}`);
    });
  }

  function paletteItems(): readonly PaletteItem[] {
    const project = bound();
    const items: PaletteItem[] = [
      projectChooserItem(() => {
        openLauncher();
        store.setLauncherTab('projects');
      }),
      createSidebarTogglePaletteItem(layout),
      ...panelItems(() => !bound(), createTerminal, chatOpen(), toggleChat),
    ];
    if (hasPreview()) items.push(previewAction(layout, hasPreview));
    items.push(
      {
        id: 'act:share',
        section: 'Commands',
        label: 'Share link',
        icon: 'share',
        run: () => void share(),
      },
      showRun()
        ? {
            id: 'act:run-project',
            section: 'Commands',
            label: 'Run again',
            icon: 'play',
            disabled: cannotRun,
            run: () => void rerunProject(),
          }
        : {
            id: 'act:stop-project',
            section: 'Commands',
            label: 'Stop project',
            icon: 'stop',
            disabled: () => !bound() || runState() === 'stopped',
            run: () => void stopPrimaryProject(),
          },
    );
    if (project) {
      const open = new Set(project.editorTabs.tabs().map((tab) => tab.path));
      for (const item of projectFileItems(project.mirror.filePaths(), open, openEditorFile))
        items.push(item);
    }
    const scratch = store.scratch();
    const active = store.activeId();
    items.push(
      ...projectItems(
        store.projects(),
        scratch,
        active,
        glyphFor,
        projectAdmissionBlocked,
        onLauncherSwitch,
      ),
      ...starterItems(scratch, active === 'scratch', projectAdmissionBlocked, onPickStarter),
      ...archiveItems(archiveBlock, exportArchive, chooseArchive),
    );
    return items;
  }

  function openPalette(): void {
    layout.closeDrawer();
    setPaletteData(paletteItems());
    setPaletteOpen(true);
  }

  const offerDetached = () =>
    hasPreview() && (layout.mode() === 'editor' || layout.mode() === 'work');

  const livePillLabel = (): string => {
    if (projectBusy()) return 'SWITCHING';
    if (previewPorts().length > 0) return 'LIVE';
    if (runState() === 'starting') return 'STARTING';
    if (runState() === 'running') return 'RUNNING';
    if (isCli() && lastProjectExit() !== undefined) {
      return lastProjectExit() === 0 ? 'COMPLETED' : `EXIT ${lastProjectExit()}`;
    }
    return 'STOPPED';
  };

  const livePillState = () => (projectBusy() ? 'switching' : effectiveRunState());

  const modeLabel = (): string => {
    const template = resolveProjectSpec(bound()?.context.plan.templateId ?? 'vite');
    const target = activePreview();
    return projectBusy()
      ? `${template.displayName} · switching`
      : !target
        ? `${template.displayName} · ${runState()}`
        : `${template.displayName} · ${target.label}`;
  };

  const dialogTargetName = (): string => {
    const dialog = store.dialog();
    if (dialog?.kind === 'rename' || dialog?.kind === 'delete') {
      return store.projects().find((project) => project.id === dialog.id)?.name ?? dialog.id;
    }
    if (dialog?.kind === 'reset') {
      return dialog.id === 'scratch'
        ? scratchDisplayName(activeGlyph().label)
        : (store.projects().find((project) => project.id === dialog.id)?.name ?? dialog.id);
    }
    return activeName();
  };

  const dialogStarterLabel = (): string => {
    const dialog = store.dialog();
    const id = dialog?.kind === 'reset' ? dialog.id : store.activeId();
    const starter =
      id === 'scratch'
        ? store.scratch()?.starter
        : store.projects().find((project) => project.id === id)?.starter;
    return glyphFor(starter ?? activeStarterId()).label;
  };

  const dialogSwitchDest = (): string => {
    const dialog = store.dialog();
    if (dialog?.kind !== 'switch') return '';
    if (dialog.pendingStarter !== undefined) {
      return `a new ${glyphFor(dialog.pendingStarter).label} scratch`;
    }
    return store.projects().find((project) => project.id === dialog.pendingId)?.name ?? 'project';
  };

  onMount(() => {
    if (capabilities.sufficient) {
      if (
        shouldOpenInstantProjectChoice({
          hasPersistedProject: hasPersistedProjectHint(),
          ...(deepLinkStarterId === undefined ? {} : { requestedStarterId: deepLinkStarterId }),
        })
      ) {
        store.setLauncherTab('starters');
        store.openLauncher();
      }
      startWorkbench();
    }
    const onKey = (event: KeyboardEvent): void => {
      if (
        (event.metaKey || event.ctrlKey) &&
        (event.key.toLowerCase() === 'k' || event.code === 'KeyK')
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (paletteOpen()) setPaletteOpen(false);
        else openPalette();
      } else if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        (event.key.toLowerCase() === 's' || event.code === 'KeyS')
      ) {
        event.preventDefault();
        event.stopPropagation();
        void saveActiveProject();
      } else if (
        (event.metaKey || event.ctrlKey) &&
        (event.key.toLowerCase() === 'w' || event.code === 'KeyW') &&
        bound()?.editorTabs.closeActive()
      ) {
        event.preventDefault();
        event.stopPropagation();
      } else if (event.key === 'Escape' && !paletteOpen()) {
        if (store.dialog() !== null) {
          setPendingSwitch(null);
          store.setDialog(null);
        } else if (store.menuFor()) store.setMenuFor(null);
        else if (store.launcherOpen() && firstRun() && store.q()) store.setQ('');
        else if (store.launcherOpen()) closeLauncher();
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (healthUi.persistenceAtRisk() || (storageMode() === 'memory' && store.dirty())) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    globalThis.window?.addEventListener('keydown', onKey, true);
    globalThis.window?.addEventListener('beforeunload', onBeforeUnload);
    onCleanup(() => {
      globalThis.window?.removeEventListener('keydown', onKey, true);
      globalThis.window?.removeEventListener('beforeunload', onBeforeUnload);
    });
  });

  onCleanup(() => {
    disposed = true;
    healthUi.dispose();
    deletePolicy.dispose();
    storeToastDismissal.dispose();
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    unsubscribeCatalog?.();
    unsubscribeCatalog = null;
    void (async () => {
      await disposeBound();
      await workbenchOwnership.close();
      runtime = null;
    })().catch((error: unknown) => console.error('[playground] close failed', error));
  });

  const showViews = createMemo(
    () => hasPreview() && (layout.chatOverlay() || layout.mode() !== 'terminal'),
  );
  const views = () =>
    showViews() && (
      <WorkspaceViews
        layout={layout}
        focusEditor={() => (editorApi ?? document.getElementById('rf-editor'))?.focus()}
      />
    );

  return (
    <div
      class="rf-app"
      data-workspace-owner={bound() === undefined ? 'chooser' : 'workspace'}
      data-project-index={workbenchReady() ? 'ready' : 'loading'}
    >
      <Show when={props.boot.swError && !swBannerDismissed()}>
        <div class="rf-banner" role="alert" data-banner="sw-error">
          <span class="rf-banner__msg">{swErrorBannerMessage(props.boot.swError ?? '')}</span>
          <button
            type="button"
            class="rf-btn rf-btn--ghost"
            onClick={() => setSwBannerDismissed(true)}
            data-action="dismiss-sw-banner"
            aria-label="Dismiss"
          >
            Dismiss
          </button>
        </div>
      </Show>

      <Show when={capabilities.sufficient}>
        <PlaygroundHealthBanner
          boot={healthUi.boot}
          issues={healthUi.issues}
          onRetry={reloadWorkbench}
          onRecover={recoverWorkbench}
          onReload={reloadWorkbench}
        />
      </Show>

      <PlaygroundHeader
        name={activeName()}
        dirty={workspaceAtRisk()}
        onSaveScratch={bound()?.context.plan.id === 'scratch' ? openSaveDialog : undefined}
        saveDisabled={projectAdmissionBlocked()}
        sessionOnly={storageMode() === 'memory'}
        hasProject={!!bound()}
        views={!layout.inlineRun() && views()}
        launcherOpen={store.launcherOpen()}
        inlineRun={layout.inlineRun()}
        status={livePillLabel()}
        port={activePreview()?.port}
        state={livePillState()}
        detail={modeLabel()}
        chatOpen={chatOpen()}
        showRun={showRun()}
        showStop={showStop()}
        runDisabled={cannotRun()}
        onRun={() => void rerunProject()}
        onStop={() => void stopPrimaryProject()}
        onOpen={openLauncher}
        onSearch={openPalette}
        onOpenPreviewTab={offerDetached() ? openPreviewTab : undefined}
        onToggleChat={toggleChat}
        onShare={() => void share()}
      />

      <Show when={capabilities.sufficient} fallback={<CapabilitiesPanel check={capabilities} />}>
        <PlaygroundWorkspace
          layout={layout}
          hasPreview={hasPreview()}
          selectSidebarView={selectSidebarView}
          newFile={newFile()}
          sidebar={
            <Show
              when={layout.view() === 'scm'}
              fallback={
                <Show when={bound()} keyed>
                  {(project) => (
                    <FileExplorer
                      vfs={project.mirror}
                      mutations={project.mutations}
                      root="/"
                      visible={!layout.sidebarCollapsed()}
                      registerNewFile={(action) => setNewFile(() => action)}
                      activePath={project.editorTabs.activePath()}
                      gitStatus={gitStatus()}
                      onOpenFile={(path) => void openEditorFile(path)}
                      onOpenLater={() => project.editorTabs.afterMutation(openEditorFile)}
                      onDownloadFile={(path) => void downloadFile(path)}
                      onCompareFiles={(left, right) => void compareFiles(left, right)}
                      onCompareWithHead={(path) => void compareWorkingFileWithHead(path)}
                      onNotify={flashToast}
                    />
                  )}
                </Show>
              }
            >
              <ScmPanel
                root="/"
                branch={scmSnapshot().branch}
                changes={scmSnapshot().changes}
                history={scmSnapshot().history}
                degraded={healthUi.issues().some(({ scope }) => scope === 'scm')}
                onOpenChange={(row) => void openScmDiff(scmChange(row))}
                onStage={(row) =>
                  runScm(() => bound()?.context.tools.scm.stage(row.path) ?? Promise.resolve())
                }
                onUnstage={(row) =>
                  runScm(() => bound()?.context.tools.scm.unstage(row.path) ?? Promise.resolve())
                }
                onDiscard={(row) => {
                  if (!globalThis.confirm(`Discard changes in ${row.relativePath}?`))
                    return Promise.resolve();
                  return runScm(
                    () => bound()?.context.tools.scm.discard(row.path) ?? Promise.resolve(),
                    undefined,
                    [row.path],
                  );
                }}
                onCommit={(message) =>
                  runScm(
                    async () => void (await bound()?.context.tools.scm.commit(message)),
                    'Committed',
                  )
                }
              />
            </Show>
          }
          editor={
            <Show when={bound()} keyed>
              {(project) => (
                <EditorPane
                  tabState={project.editorTabs}
                  compact={layout.compact()}
                  narrowSplit={layout.geometry().narrowSplit}
                  initialEditorFiles={() => project.editorTabs.initialFiles}
                  root={() => '/'}
                  vfs={project.mirror}
                  registerApi={(api) => bindEditor(api, project)}
                  onActive={(info) => {
                    setActiveFile(info.label);
                    setActiveLang(info.language);
                  }}
                  onFileWritten={(path, content) => {
                    // TODO(backlog: playground/editor-conflict-recovery)
                    return project.documents.write(path, content);
                  }}
                  persistenceAtRisk={healthUi.persistenceAtRisk}
                  readNodeModulesFile={(path) =>
                    readPlaygroundEditorRemoteFile(project.context.session.files, path)
                  }
                  readGitOriginalText={(input) =>
                    readPlaygroundGitOriginalText(project.context.tools.scm, project.mirror, input)
                  }
                  gitStatus={gitStatus}
                  onError={flashError}
                />
              )}
            </Show>
          }
          preview={
            <PreviewPanel
              initialPort={previewPorts()[0]?.port}
              onOpenTab={openPreviewTab}
              onNotify={flashToast}
              ports={previewPorts}
              onPreviewChange={setAgentPreview}
              onShownChange={setShownPreview}
            />
          }
          terminal={
            <BottomPanel
              actions={<TerminalToggle layout={layout} />}
              maximized={layout.mode() === 'terminal'}
              collapsed={layout.consoleCollapsed()}
              problemsSelected={layout.problemsSelected()}
              onShowProblems={layout.showProblems}
              sessions={sessions()}
              projectSessionId={primaryTab()?.id}
              activeSessionId={activeSessionId()}
              terminalFocus={terminalFocus()}
              onToggleCollapse={layout.toggleConsole}
              onSelectSession={(id) => {
                layout.revealTerminal();
                bound()?.terminal.select(id);
                setTerminalFocus({ focusId: id });
              }}
              onCreateSession={createTerminal}
              onCloseSession={(id, active) => {
                terminalWriters.delete(id);
                const closing = bound()?.terminal.closeSession(id);
                if (active) setTerminalFocus({ focusId: activeSessionId() });
                void closing?.catch((error: unknown) => {
                  flashError(`Terminal close failed: ${errorMessage(error)}`);
                });
              }}
              attach={(id, writer) => {
                terminalWriters.set(id, writer);
                bound()?.terminal.attach(id, writer);
              }}
              historyRecords={terminalHistory}
              completer={(id, line, cursor) => bound()?.terminal.complete(id, line, cursor) ?? null}
              onCompletionError={(error) => flashError(`Completion failed: ${errorMessage(error)}`)}
              onLink={(uri) => openTerminalLink(uri)}
              onSignal={(id, signal) => bound()?.terminal.signal(id, signal)}
              onRawInput={(id, data) => void bound()?.terminal.write(id, data)}
              onResize={(id, dims) => void bound()?.terminal.resize(id, dims.cols, dims.rows)}
              onLine={runTerminalLine}
              bindPresenter={(id, run) => bound()?.terminal.bindPresenter(id, run) ?? (() => {})}
              diagnostics={diagnostics()}
              onOpenProblem={(path, line, column) =>
                void openEditorFile(path, { reveal: { line, column } })
              }
            />
          }
          chat={
            <Show when={layout.chatMounted() && bound()} keyed>
              {(project) => (
                <ChatPanelSlot
                  visible={chatOpen()}
                  context={project.context}
                  terminalUi={project.terminal}
                  preview={() => (bound() === project ? agentPreview() : undefined)}
                  onFileChanged={layout.revealAgentChanges}
                  showTerminal={(signal) => {
                    layout.revealTerminal('agent');
                    return waitForTerminalPanel(signal);
                  }}
                  onClose={layout.closeChat}
                />
              )}
            </Show>
          }
        />

        <Show
          when={degradedBannerVisible({
            storage: storageMode(),
            bannerDismissed: bannerDismissed(),
            launcherOpen: store.launcherOpen(),
          })}
        >
          <DegradedBanner
            onReEnable={() => globalThis.location?.reload()}
            onDismiss={() => setBannerDismissed(true)}
          />
        </Show>
        <StatusBar
          mode={machine.mode()}
          modeLabel={modeLabel()}
          activeFile={activeFile()}
          language={activeLang()}
          isOpfs={storageMode() === 'opfs'}
          storageMode={storageMode()}
          storagePersisted={
            props.boot.storage.available ? props.boot.storage.persistedAfter : undefined
          }
          storageUsage={props.boot.storage.available ? props.boot.storage.usage : undefined}
          storageQuota={props.boot.storage.available ? props.boot.storage.quota : undefined}
          storageReason={props.boot.storage.error ?? props.boot.vfsBoot.reason}
          coi={isCrossOriginIsolated()}
          activeName={activeName()}
          activeStarter={activeGlyph().label}
          dirty={healthUi.persistenceAtRisk() || (storageMode() === 'memory' && store.dirty())}
          onImport={chooseArchive}
          importBlock={archiveBlock('import')}
          onExport={() => void exportArchive()}
          exportDisabled={exportBlocked()}
          exportTitle={archiveBlock('export')}
          navigation={
            layout.bottomTools() && (
              <WorkspaceNavigation
                select={selectSidebarView}
                drawer={layout.drawer() ? layout.view() : undefined}
                branch={scmSnapshot().branch}
              />
            )
          }
          views={layout.inlineRun() && views()}
          gitBranch={!layout.bottomTools() ? scmSnapshot().branch : undefined}
          onGit={() => selectSidebarView('scm')}
          onTerminal={layout.toggleTerminal}
          terminalVisible={layout.terminalVisible()}
          terminalStatus={sessions().find((s) => s.id === activeSessionId())?.status}
        />
      </Show>

      <Launcher
        open={store.launcherOpen()}
        notice={
          <Show when={store.toast()} keyed>
            {(message) => (
              <output class="rf-toast" data-tone={message.kind === 'error' ? 'error' : 'success'}>
                {message.text}
                <Show when={message.undo}>
                  <button type="button" class="rf-toast__undo" onClick={undoDelete}>
                    Undo
                  </button>
                </Show>
              </output>
            )}
          </Show>
        }
        firstRun={firstRun()}
        tab={store.launcherTab()}
        presets={PRESETS}
        projects={store.projects()}
        scratch={store.scratch()}
        activeId={store.activeId()}
        ownerBlocked={projectAdmissionBlocked()}
        instantPrepareLabel={instantPrepareLabel()}
        persistenceProgress={instantPersistence()}
        storage={store.storage()}
        storagePersisted={props.boot.storage.available && props.boot.storage.persistedAfter}
        menuFor={store.menuFor()}
        archiveBlocked={exportBlocked()}
        q={store.q()}
        cat={(store.cat() ?? 'all') as 'all' | StarterGroup}
        glyphFor={glyphFor}
        onTab={(tab) => {
          store.setLauncherTab(tab);
          saveLauncherTab(browserLocalStorage(), tab);
        }}
        onClose={closeLauncher}
        onSearch={store.setQ}
        onCat={store.setCat}
        onPickStarter={onPickStarter}
        onSwitch={onLauncherSwitch}
        onSave={openSaveDialog}
        onMenu={store.setMenuFor}
        onMenuAction={onMenuAction}
        onResetSandbox={() => store.openDialog({ kind: 'reset-sandbox' })}
      />

      <ProjectDialogs
        dialog={store.dialog()}
        sessionOnly={storageMode() === 'memory'}
        ownerBlocked={projectAdmissionBlocked()}
        saveName={saveName()}
        renameName={renameName()}
        targetName={dialogTargetName()}
        starterLabel={dialogStarterLabel()}
        switchDest={dialogSwitchDest()}
        onSaveName={setSaveName}
        onRenameName={setRenameName}
        onCancel={() => {
          setPendingSwitch(null);
          store.setDialog(null);
        }}
        onConfirmSave={() => void confirmSave()}
        onConfirmRename={() => void confirmRename()}
        onConfirmReset={() => void confirmReset()}
        onConfirmDelete={confirmDelete}
        onConfirmResetSandbox={() => void resetBrowserSandbox()}
        onSwitchSaveThen={switchSaveThen}
        onSwitchDiscardThen={switchDiscardThen}
      />

      <Show when={toast()} keyed>
        {(message) => (
          <output class="rf-toast" data-tone={message.tone}>
            <Show when={message.tone === 'success'}>
              <span class="rf-toast__ico" aria-hidden="true">
                <Icon name="check" size={14} />
              </span>
            </Show>
            {message.message}
          </output>
        )}
      </Show>
      <CommandPalette
        open={paletteOpen()}
        compact={!layout.inlineRun()}
        items={paletteData()}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}
