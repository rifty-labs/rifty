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

type Surface = 'editor' | 'preview' | 'terminal';
const RAIL_WIDTH = 46;
export type LayoutController = ReturnType<typeof useLayout>;

// Persist user preferences. The live bounds include banners, chat and compact navigation,
// none of which should overwrite a desktop size (ADR-0747).
export function useLayout(hasPreview: () => boolean, hasChat: () => boolean) {
  const storage = browserLocalStorage();
  const initial = loadLayout(storage);
  const [sidebarW, setSidebarW] = createSignal(initial.sidebarW);
  const [consoleH, setConsoleH] = createSignal(initial.consoleH);
  const [previewW, setPreviewW] = createSignal(initial.previewW);
  const [collapsed, setCollapsed] = createSignal(initial.sidebarCollapsed);
  const [preferCollapsed, setConsoleCollapsed] = createSignal(initial.consoleCollapsed);
  const [view, setView] = createSignal<SidebarView>(initial.view);
  const [drawer, setDrawer] = createSignal(false);
  const [focus, setFocus] = createSignal<Surface>();
  const [size, setSize] = createSignal({ width: window.innerWidth, height: window.innerHeight });
  const compact = createMemo(() => size().width < 1160);
  const sidebarCollapsed = () => (compact() ? !drawer() : collapsed());
  const persist = () =>
    saveLayout(storage, {
      sidebarW: sidebarW(),
      consoleH: consoleH(),
      previewW: previewW(),
      sidebarCollapsed: collapsed(),
      consoleCollapsed: preferCollapsed(),
      view: view(),
    });

  function observe(el: HTMLElement) {
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  }

  const geometry = createMemo(() => {
    const { width, height } = size();
    const rail = compact() || collapsed();
    const chat = !hasChat() || width < 740 ? 0 : width >= 1400 ? 348 : width >= 1160 ? 316 : 300;
    const minEditor = chat ? 500 : 426;
    const minSplit = minEditor + LAYOUT_BOUNDS.previewW[0];
    const reservePreview = hasPreview() && width - chat - LAYOUT_BOUNDS.sidebarW[0] - 2 >= minSplit;
    const maxSidebar = clampSize(
      width - chat - (reservePreview ? minSplit : minEditor) - 2,
      ...LAYOUT_BOUNDS.sidebarW,
    );
    const side = rail ? RAIL_WIDTH : Math.min(sidebarW(), maxSidebar);
    // Each splitter owns a single track, with a wider pointer target on top of its neighbours.
    const available = width - chat - side - 2;
    const maxPreview = clampSize(available - minEditor, ...LAYOUT_BOUNDS.previewW);
    const maxConsole = clampSize(height - 225, ...LAYOUT_BOUNDS.consoleH);
    const defaultConsole = clampSize(height / 4, 174, 256);
    const preferred = consoleH();
    return {
      chat,
      side,
      maxSidebar,
      maxPreview,
      maxConsole,
      defaultConsole,
      preview: Math.min(previewW(), maxPreview),
      bottom: Math.min(preferred === 'auto' ? defaultConsole : preferred, maxConsole),
      canSplit: available >= minSplit,
      splitWithRail: available < minSplit && width - chat - RAIL_WIDTH - 2 >= minSplit,
    };
  });
  const mode = createMemo(() => {
    if (focus() === 'terminal') return 'terminal';
    if (!hasPreview()) return 'work';
    return focus() ?? (geometry().canSplit ? 'split' : 'work');
  });
  const consoleCollapsed = () => mode() !== 'terminal' && preferCollapsed();
  createEffect(() => {
    if (!compact()) setDrawer(false);
    if (!hasPreview() && focus() !== 'terminal') setFocus(undefined);
  });

  function selectView(next: SidebarView) {
    const hide = !sidebarCollapsed() && view() === next;
    batch(() => {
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
  function splitWithRail() {
    if (!geometry().splitWithRail) return;
    batch(() => {
      setFocus(undefined);
      setCollapsed(true);
      persist();
    });
  }
  return {
    geometry,
    observe,
    compact,
    drawer,
    mode,
    terminalVisible: () => mode() !== 'preview' && mode() !== 'editor' && !consoleCollapsed(),
    toggleFocus,
    splitWithRail,
    revealEditor,
    revealTerminal,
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
      setPreviewW(LAYOUT_DEFAULTS.previewW);
      persist();
    },
  };
}
