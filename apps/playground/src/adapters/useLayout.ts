import { batch, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { browserLocalStorage } from '../glue/browser-storage.ts';
import {
  LAYOUT_BOUNDS,
  LAYOUT_DEFAULTS,
  type SidebarView,
  loadLayout,
  saveLayout,
} from '../glue/layout-store.ts';
import { clampSize } from '../glue/splitter-size.ts';

type WorkspaceMode = 'work' | 'split';
type Maximized = 'editor' | 'preview' | 'terminal';
export type LayoutController = ReturnType<typeof useLayout>;

// Persist user preferences. The live bounds include banners, chat and compact navigation,
// none of which should overwrite a desktop size (ADR-0747).
export function useLayout(
  hasPreview: () => boolean,
  hasProject: () => boolean,
  isCli: () => boolean,
) {
  const storage = browserLocalStorage();
  const initial = loadLayout(storage);
  const [sidebarW, setSidebarW] = createSignal(initial.sidebarW);
  const [consoleH, setConsoleH] = createSignal(initial.consoleH);
  const [previewW, setPreviewW] = createSignal(initial.autoPreview ? undefined : initial.previewW);
  const [collapsed, setCollapsed] = createSignal(initial.sidebarCollapsed);
  const [preferCollapsed, setConsoleCollapsed] = createSignal(initial.consoleCollapsed);
  const [view, setView] = createSignal<SidebarView>(initial.view);
  const [drawer, setDrawer] = createSignal(false);
  const [chatState, setChatState] = createSignal<'closed' | 'open' | 'background'>('closed');
  const [workspaceMode, setWorkspaceMode] = createSignal<WorkspaceMode>();
  const [maximized, setMaximized] = createSignal<Maximized>();
  const focus = () => maximized() ?? workspaceMode();
  const [problemsSelected, setProblemsSelected] = createSignal(false);
  const [size, setSize] = createSignal({ width: window.innerWidth, height: window.innerHeight });
  const hasChat = () => chatState() === 'open' && hasProject();
  const chatOverlay = () => hasChat() && size().width < 740;
  // Switching away from a full-width chat keeps its draft and running session.
  function revealWork() {
    if (chatOverlay()) setChatState('background');
  }
  const compact = createMemo(() => size().width < 1160);
  const inlineRun = () => size().width >= 600;
  const bottomTools = createMemo(() => inlineRun() && size().width <= 940);
  const persist = () =>
    saveLayout(storage, {
      sidebarW: sidebarW(),
      consoleH: consoleH(),
      previewW: previewW() ?? LAYOUT_DEFAULTS.previewW,
      ...(previewW() === undefined ? { autoPreview: true } : {}),
      sidebarCollapsed: collapsed(),
      consoleCollapsed: preferCollapsed(),
      view: view(),
    });

  function observe(el: HTMLElement) {
    const measure = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setSize((last) =>
        last.width === width && last.height === height ? last : { width, height },
      );
    };
    // Resolve breakpoints before the editor and terminal measure their columns.
    window.addEventListener('resize', measure);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    onCleanup(() => {
      window.removeEventListener('resize', measure);
      observer.disconnect();
    });
  }

  const geometry = createMemo(() => {
    const { width, height } = size();
    const rail = compact() || collapsed();
    const chat = !hasChat() || chatOverlay() ? 0 : clampSize(width / 5, 268, 348);
    const pageTarget = chat ? 360 : 368;
    const codeTarget = chat ? 580 : 600;
    const minEditor = !chat && bottomTools() ? 479 : 500;
    const minSplit = minEditor + LAYOUT_BOUNDS.previewW[0];
    const reservePreview = hasPreview() && width - chat - LAYOUT_BOUNDS.sidebarW[0] - 2 >= minSplit;
    // A wider window may restore Files, but must not narrow the page to do it.
    const columns = width - chat - (bottomTools() ? 1 : 2);
    const sidebarRoom = width - chat - (reservePreview ? minSplit : minEditor) - 2;
    const maxSidebar = clampSize(
      chat && reservePreview
        ? Math.min(sidebarRoom, Math.max(200, columns - 600 - pageTarget))
        : sidebarRoom,
      ...LAYOUT_BOUNDS.sidebarW,
    );
    const railWidth = clampSize(columns - minSplit, 46, 50);
    const preferredSide = bottomTools() ? 0 : rail ? railWidth : Math.min(sidebarW(), maxSidebar);
    // Split can borrow the tree's space without changing the user's sidebar preference.
    const splitWithRail = columns - preferredSide < minSplit && columns - railWidth >= minSplit;
    // When chat first opens, favour a readable line over a fourth column.
    const foldForChat =
      chat > 0 &&
      !rail &&
      !focus() &&
      view() === 'explorer' &&
      reservePreview &&
      columns - preferredSide < codeTarget + pageTarget;
    const temporaryRail = foldForChat || (splitWithRail && focus() === 'split');
    const side = temporaryRail ? railWidth : preferredSide;
    // Size all tracks from one measurement. A new window width with the old
    // sidebar and preview can shrink xterm to just a few cells before resize.
    const workspace = width - side - chat - (side ? 1 : 0);
    const available = workspace - 1;
    // A manual tablet Split can use a narrower page at its native width.
    const optionalSplit = bottomTools() && !chat && width >= 720 && available < minSplit;
    const narrowSplit = optionalSplit && focus() === 'split' && hasPreview();
    const maxPreview = clampSize(available - minEditor, ...LAYOUT_BOUNDS.previewW);
    // Grow the editor to about 72 columns alongside a phone-sized page.
    const code = clampSize(available - pageTarget, codeTarget, 640);
    const phone = LAYOUT_BOUNDS.previewW[0];
    const fitted = clampSize(
      available - code,
      phone,
      foldForChat ? pageTarget : LAYOUT_DEFAULTS.previewW,
    );
    const preview = narrowSplit
      ? available - minEditor
      : Math.min(previewW() ?? fitted, maxPreview);
    const maxConsole = clampSize(height - 225, ...LAYOUT_BOUNDS.consoleH);
    // Six terminal rows plus the header and insets. Taller windows show more history.
    const defaultConsole = isCli()
      ? clampSize(height * 0.4, 275, 350)
      : bottomTools()
        ? clampSize(Math.floor(height / 5), 150, 256)
        : clampSize(Math.floor(height * 0.23), 166, 256);
    const preferred = consoleH();
    return {
      chat,
      side,
      workspace,
      maxSidebar,
      maxPreview,
      maxConsole,
      defaultConsole,
      preview,
      bottom: Math.min(preferred === 'auto' ? defaultConsole : preferred, maxConsole),
      canSplit: available >= minSplit,
      canSplitWithSidebar: reservePreview,
      optionalSplit,
      narrowSplit,
      splitWithRail,
      temporaryRail,
    };
  });
  const sidebarCollapsed = () => (compact() ? !drawer() : collapsed() || geometry().temporaryRail);
  const mode = createMemo(() => {
    if (focus() === 'terminal') return 'terminal';
    if (!hasPreview()) return 'work';
    if (focus() === 'split' && !geometry().canSplit && !geometry().optionalSplit) return 'work';
    return focus() ?? (geometry().canSplit ? 'split' : 'work');
  });
  const consoleCollapsed = () => mode() !== 'terminal' && preferCollapsed();
  const terminalVisible = () =>
    !problemsSelected() &&
    !chatOverlay() &&
    mode() !== 'preview' &&
    mode() !== 'editor' &&
    !consoleCollapsed();
  createEffect(() => {
    if (!compact()) setDrawer(false);
    if (!hasPreview()) {
      setWorkspaceMode(undefined);
      if (maximized() !== 'terminal') setMaximized(undefined);
    }
    if (focus() === 'split' && !hasChat() && !geometry().splitWithRail && !geometry().optionalSplit)
      setWorkspaceMode(undefined);
    if (focus() === 'work' && !hasChat()) setWorkspaceMode(undefined);
  });

  function selectView(next: SidebarView) {
    const hide = !sidebarCollapsed() && view() === next;
    batch(() => {
      if (!compact() && !hide && hasChat() && mode() === 'split')
        setWorkspaceMode(geometry().canSplitWithSidebar ? 'split' : 'work');
      setView(next);
      if (compact()) setDrawer(!hide);
      else {
        setCollapsed(hide);
        persist();
      }
    });
  }
  function toggleConsole() {
    setConsoleCollapsed((c) => !c);
    persist();
  }
  function revealEditor() {
    revealWork();
    if (mode() === 'terminal' || mode() === 'preview') setMaximized(undefined);
    setDrawer(false);
  }
  function revealTerminal(source: 'user' | 'agent' = 'user') {
    if (source === 'user') revealWork();
    if (mode() === 'preview' || mode() === 'editor') setMaximized(undefined);
    setProblemsSelected(false);
    if (consoleCollapsed()) toggleConsole();
    setDrawer(false);
  }
  function toggleFocus(surface: Maximized) {
    const restore = !chatOverlay() && focus() === surface;
    revealWork();
    setMaximized(restore ? undefined : surface);
  }
  function showView(view: WorkspaceMode | 'editor' | 'preview') {
    revealWork();
    if (view === 'editor' || view === 'preview') return setMaximized(view);
    setMaximized(undefined);
    if (hasChat()) return setWorkspaceMode(view);
    const natural = geometry().canSplit && !geometry().temporaryRail ? 'split' : 'work';
    setWorkspaceMode(view === natural ? undefined : view);
  }
  return {
    chatOpen: hasChat,
    chatMounted: () => chatState() !== 'closed',
    chatOverlay,
    toggleChat: () => setChatState(hasChat() ? 'closed' : 'open'),
    closeChat: () => setChatState('closed'),
    geometry,
    observe,
    compact,
    bottomTools,
    inlineRun,
    drawer,
    mode,
    problemsSelected,
    showProblems() {
      if (consoleCollapsed()) toggleConsole();
      setProblemsSelected(true);
    },
    terminalVisible,
    toggleTerminal() {
      setDrawer(false);
      if (!terminalVisible()) revealTerminal();
      else if (mode() === 'terminal') setMaximized(undefined);
      else toggleConsole();
    },
    toggleFocus,
    showView,
    revealEditor,
    revealTerminal,
    revealAgentChanges(kind: 'create' | 'edit') {
      if (focus() || !hasPreview()) return;
      // Make the result visible without overriding an explicit layout.
      if (kind === 'create' ? geometry().temporaryRail : geometry().splitWithRail)
        setWorkspaceMode('split');
    },
    restore() {
      setMaximized(undefined);
      setWorkspaceMode(undefined);
      setProblemsSelected(false);
      if (chatState() === 'background') setChatState('closed');
    },
    sidebarCollapsed,
    consoleCollapsed,
    view,
    selectView,
    toggleSidebar: () => selectView(view()),
    closeDrawer: () => setDrawer(false),
    toggleConsole,
    setSidebarW,
    setConsoleH,
    setPreviewW,
    persist,
    resetSidebarW() {
      setSidebarW(LAYOUT_DEFAULTS.sidebarW);
      persist();
    },
    resetConsoleH() {
      setConsoleH(LAYOUT_DEFAULTS.consoleH);
      persist();
    },
    resetPreviewW() {
      setPreviewW(undefined);
      persist();
    },
  };
}
