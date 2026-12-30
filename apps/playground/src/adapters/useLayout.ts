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

type Surface = 'editor' | 'preview' | 'terminal' | 'work' | 'split';
const RAIL_WIDTH = 46;
export type LayoutController = ReturnType<typeof useLayout>;

// Persist user preferences. The live bounds include banners, chat and compact navigation,
// none of which should overwrite a desktop size (ADR-0747).
export function useLayout(hasPreview: () => boolean, hasChat: () => boolean, isCli: () => boolean) {
  const storage = browserLocalStorage();
  const initial = loadLayout(storage);
  const [sidebarW, setSidebarW] = createSignal(initial.sidebarW);
  const [consoleH, setConsoleH] = createSignal(initial.consoleH);
  const [previewW, setPreviewW] = createSignal(initial.autoPreview ? undefined : initial.previewW);
  const [collapsed, setCollapsed] = createSignal(initial.sidebarCollapsed);
  const [preferCollapsed, setConsoleCollapsed] = createSignal(initial.consoleCollapsed);
  const [view, setView] = createSignal<SidebarView>(initial.view);
  const [drawer, setDrawer] = createSignal(false);
  const [focus, setFocus] = createSignal<Surface>();
  const [size, setSize] = createSignal({ width: window.innerWidth, height: window.innerHeight });
  const compact = createMemo(() => size().width < 1160);
  const inlineRun = () => size().width >= 600;
  const headerTools = createMemo(() => inlineRun() && size().width <= 940);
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
    // At 1280 px leave 190 for Files, 500 for source, 320 for the page and two dividers.
    const chat =
      !hasChat() || width < 740 ? 0 : width >= 1560 ? 348 : clampSize(width - 1012, 268, 316);
    const minEditor = !chat && headerTools() ? 479 : 500;
    const minSplit = minEditor + LAYOUT_BOUNDS.previewW[0];
    const reservePreview = hasPreview() && width - chat - LAYOUT_BOUNDS.sidebarW[0] - 2 >= minSplit;
    // In four columns give the editor its first 600 px before growing the tree past 220.
    const sidebarRoom = width - chat - (reservePreview ? minSplit : minEditor) - 2;
    const maxSidebar = clampSize(
      chat && reservePreview
        ? Math.min(sidebarRoom, Math.max(220, sidebarRoom - (600 - minEditor)))
        : sidebarRoom,
      ...LAYOUT_BOUNDS.sidebarW,
    );
    const preferredSide = headerTools() ? 0 : rail ? RAIL_WIDTH : Math.min(sidebarW(), maxSidebar);
    // Split can borrow the tree's space without changing the user's sidebar preference.
    const columns = width - chat - (headerTools() ? 1 : 2);
    const splitWithRail = columns - preferredSide < minSplit && columns - RAIL_WIDTH >= minSplit;
    // When chat first opens, favour a readable line over a fourth column.
    const foldForChat =
      chat > 0 &&
      !rail &&
      !focus() &&
      view() === 'explorer' &&
      reservePreview &&
      columns - preferredSide < 560 + LAYOUT_BOUNDS.previewW[0];
    const temporaryRail = foldForChat || (splitWithRail && focus() === 'split');
    const side = temporaryRail ? RAIL_WIDTH : preferredSide;
    // Size all tracks from one measurement. A new window width with the old
    // sidebar and preview can shrink xterm to just a few cells before resize.
    const workspace = width - side - chat - (side ? 1 : 0);
    const available = workspace - 1;
    // At tablet widths, a manually opened Split puts the console under both panes.
    const optionalSplit = headerTools() && !chat && width >= 720 && available < minSplit;
    const fullWidthConsole = optionalSplit && focus() === 'split' && hasPreview();
    const maxPreview = clampSize(available - minEditor, ...LAYOUT_BOUNDS.previewW);
    // Grow the editor to about 72 columns alongside a phone-sized page.
    const code = clampSize(available - 368, 600, 640);
    const fitted = clampSize(available - code, LAYOUT_BOUNDS.previewW[0], LAYOUT_DEFAULTS.previewW);
    // Leave room for 53 code columns and the fold gutter.
    const phone = LAYOUT_BOUNDS.previewW[0];
    const preview = fullWidthConsole
      ? Math.min(phone, available - 463)
      : Math.min(previewW() ?? fitted, maxPreview);
    const maxConsole = clampSize(height - 225, ...LAYOUT_BOUNDS.consoleH);
    // Six terminal rows plus the header and insets. Taller windows show more history.
    const defaultConsole = isCli()
      ? clampSize(height * 0.4, 275, 350)
      : headerTools()
        ? clampSize(Math.floor(height / 5), fullWidthConsole ? 148 : 152, 256)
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
      previewScale: Math.min(1, preview / phone),
      bottom: Math.min(preferred === 'auto' ? defaultConsole : preferred, maxConsole),
      canSplit: available >= minSplit,
      canSplitWithSidebar: reservePreview,
      optionalSplit,
      fullWidthConsole,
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
  createEffect(() => {
    if (!compact()) setDrawer(false);
    if (!hasPreview() && focus() !== 'terminal') setFocus(undefined);
    if (focus() === 'split' && !hasChat() && !geometry().splitWithRail && !geometry().optionalSplit)
      setFocus(undefined);
    if (focus() === 'work' && !hasChat()) setFocus(undefined);
  });

  function selectView(next: SidebarView) {
    const hide = !sidebarCollapsed() && view() === next;
    batch(() => {
      if (!compact() && !hide && hasChat() && mode() === 'split')
        setFocus(geometry().canSplitWithSidebar ? 'split' : 'work');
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
    if (mode() === 'terminal' || mode() === 'preview') setFocus(undefined);
    setDrawer(false);
  }
  function revealTerminal() {
    if (mode() === 'preview' || mode() === 'editor') setFocus(undefined);
    if (consoleCollapsed()) toggleConsole();
    setDrawer(false);
  }
  function toggleFocus(surface: Surface) {
    setFocus((f) => (f === surface ? undefined : surface));
  }
  function showView(view: Exclude<Surface, 'terminal'>) {
    if (hasChat()) return setFocus(view);
    const natural = geometry().canSplit && !geometry().temporaryRail ? 'split' : 'work';
    setFocus(view === natural ? undefined : view);
  }
  return {
    geometry,
    observe,
    compact,
    headerTools,
    stacked: () => headerTools() && size().width < 720,
    inlineRun,
    drawer,
    mode,
    terminalVisible: () => mode() !== 'preview' && mode() !== 'editor' && !consoleCollapsed(),
    toggleFocus,
    showView,
    revealEditor,
    revealTerminal,
    revealAgentChanges(kind: 'create' | 'edit') {
      if (focus() || !hasPreview()) return;
      // Make the result visible without overriding an explicit layout.
      if (kind === 'create' ? geometry().temporaryRail : geometry().splitWithRail)
        setFocus('split');
    },
    restore: () => setFocus(undefined),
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
