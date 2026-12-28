/**
 * M10 preview panel — iframe consumes the exact routed URL published by the
 * owner PreviewRegistry after its Service Worker bridge proof.
 *
 * Two-step readiness so the pill never lies:
 *   1. Poll the published URL until an upstream server responds — proves the
 *      server is up and the SW bridge round-trips a *subresource* request
 *      (including real upstream non-2xx responses like Vite's 403).
 *   2. Point the iframe at the route and check the nav actually *committed*
 *      (frame left `about:blank`). A sub-frame nav can abort on commit even
 *      when the subresource fetch succeeds, so report `live` only on a real
 *      document load, `unavailable` otherwise.
 *
 * ADR-0074: under cross-origin isolation (COEP credentialless) the SW routes
 * every request from inside the preview iframe — nav and subresources — to the
 * controlling window owning the port, so the route commits in-frame. The
 * two-step check is kept as an honest safety net for a genuinely-down server.
 *
 * Warm-up budget + hook assembly live in preview-panel-core.ts (ADR-0077: the
 * probe deadline spans a Real Vite npm install; per-probe abort caps a hung
 * cross-realm bridge fetch).
 *
 * Manual Reload reuses the warm-up/remount path. File edits are refreshed by the
 * iframe's own HMR client (ADR-0126), not by parent snapshot updates.
 */
import {
  type Accessor,
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  mapArray,
  onCleanup,
  untrack,
} from 'solid-js';
import { copyToClipboard } from '../glue/clipboard.ts';
import { Icon } from './icons.tsx';
import {
  type PreviewAsker,
  openPreviewTab,
  previewCandidates,
  previewPrefixFromUrl,
  runPreviewAsk,
  runPreviewFrameWarmup,
} from './preview-panel-core.ts';

export interface PreviewPanelEntry {
  readonly port: number;
  readonly url: string;
  readonly label: string;
  readonly source: 'dev-server' | 'preview' | 'node';
}

const sameEntry = (a: PreviewPanelEntry, b: PreviewPanelEntry): boolean =>
  a.port === b.port && a.url === b.url && a.label === b.label && a.source === b.source;

export interface PreviewPanelTarget {
  readonly url: string;
  readonly frame: HTMLIFrameElement;
}

// `unreachable` = the route never got an upstream response (dev server down);
// `error` = the route responded but the in-page frame didn't commit. Distinct so
// the overlay never claims a running server it hasn't observed.
type Phase = 'starting' | 'live' | 'error' | 'unreachable';

// Which port the switcher should show given the live set + current selection
// (ADR-0155/0173). Empty set → keep current until the registry publishes. A
// hand-picked selection (user clicked the switcher) is never displaced while
// its port stays live. Else a port NEWLY published since the previous reconcile
// auto-selects regardless of registry position or source — the registry orders
// [dev-server, preview, node], so `npm run dev` inserts FIRST while a node
// server is live and must still win (several new at once → last new in registry
// order; backlog: playground/generic-dev-server-lifecycle). Else current-if-live,
// then fallback last.
export function reconcileSelectedPort(
  entries: readonly PreviewPanelEntry[],
  current: number,
  knownPorts?: ReadonlySet<number>,
  manualPort?: number | null,
): number {
  const last = entries.at(-1);
  if (!last) return current;
  if (manualPort != null && entries.some((e) => e.port === manualPort)) return manualPort;
  const latestNew = knownPorts
    ? [...entries].reverse().find((entry) => !knownPorts.has(entry.port))
    : undefined;
  if (latestNew) return latestNew.port;
  if (entries.some((e) => e.port === current)) return current;
  return last.port;
}

export function PreviewPanel(props: {
  initialPort?: number;
  onOpenTab?: (url: string) => void;
  /** Toast bridge for copy-URL feedback. */
  onNotify?: (message: string, tone: 'error' | 'success') => void;
  /** Live previews published by the owner registry (ADR-0278). */
  ports?: Accessor<readonly PreviewPanelEntry[]>;
  onPreviewChange?: (target: PreviewPanelTarget | undefined) => void;
}) {
  const [port, setPort] = createSignal(props.initialPort ?? 3000);
  const [phase, setPhase] = createSignal<Phase>('starting');
  const [retry, setRetry] = createSignal(0);
  const [frameEpoch, setFrameEpoch] = createSignal(0);
  let frame: HTMLIFrameElement | undefined;

  // An entry that a later snapshot repeats stays the same object: its option and the frame stay.
  const entries = createMemo<readonly PreviewPanelEntry[]>(
    (was) => (props.ports?.() ?? []).map((entry) => was.find((e) => sameEntry(e, entry)) ?? entry),
    [],
  );
  const selectedEntry = createMemo<PreviewPanelEntry | undefined>(
    () => entries().find((entry) => entry.port === port()) ?? entries().at(-1),
  );
  /** By URL, what a live port answered at `/`: a page (HTML, 2xx or 3xx) or not. */
  const [answers, setAnswers] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  createEffect(() => {
    const live = new Set(entries().map((entry) => entry.url));
    setAnswers((all) =>
      [...all.keys()].every((url) => live.has(url))
        ? all
        : new Map([...all].filter(([url]) => live.has(url))),
    );
  });
  const previewUrl = (): string | undefined => selectedEntry()?.url;
  const frameKey = createMemo(() => ({ epoch: frameEpoch() }));
  createEffect(() => {
    const url = previewUrl();
    props.onPreviewChange?.(url && phase() === 'live' && frame ? { url, frame } : undefined);
  });
  onCleanup(() => props.onPreviewChange?.(undefined));

  // Keep the selected port valid against the live set. A page displaces a port without one, whenever it
  // opened, and none of those displaces a page; among equals any newly published server auto-selects. A
  // hand-picked switcher choice survives until its port leaves the live set (then normal rules resume). A
  // removed selection falls back to the last entry. `knownPorts` is the set the previous reconcile chose
  // from; to the page shown, one that opened before it is no news, however late it answers. `initialPort` is
  // a default, never a manual pick.
  let knownPorts: ReadonlySet<number> = new Set<number>();
  let opened: readonly number[] = [];
  let manualPort: number | null = null;
  createEffect(() => {
    const live = entries();
    if (manualPort !== null && !live.some((e) => e.port === manualPort)) manualPort = null;
    const candidates = manualPort === null ? previewCandidates(live, answers()) : live;
    const ports = live.map((e) => e.port);
    opened = [...new Set([...opened.filter((p) => ports.includes(p)), ...ports])];
    const older = candidates.some((e) => e.port === port())
      ? opened.slice(0, opened.indexOf(port()))
      : [];
    const known = new Set([...knownPorts, ...older]);
    const next = reconcileSelectedPort(candidates, port(), known, manualPort);
    knownPorts = new Set(candidates.map((e) => e.port));
    if (next !== port()) setPort(next);
  });

  function openTab(): void {
    const url = previewUrl();
    if (url === undefined) return;
    openPreviewTab(url, props.onOpenTab, (url, target) => {
      globalThis.window?.open(url, target);
    });
  }

  let asksAgain = false;
  function reload(): void {
    asksAgain = true;
    setRetry((n) => n + 1); // Reload doubles as retry before we're live.
  }

  function remountFrame(): void {
    frame = undefined;
    setFrameEpoch((n) => n + 1);
  }

  // The displayed `localhost:<port>` host is virtual (no real TCP listener) —
  // the registry supplies the exact SW-routed URL only after bridge proof. Since
  // ADR-0160 the SW routes a foreign tab's preview requests port-keyed to the
  // playground window that owns the port, so a copied URL loads in a separate
  // tab while that playground tab stays open (the dev server lives in its owner
  // worker); a missing owner renders an honest 503. The ↗ wrapper stays the
  // most robust path (inherits opener context).
  async function copyUrl(): Promise<void> {
    const routedUrl = previewUrl();
    if (routedUrl === undefined) return;
    const url = new URL(routedUrl, globalThis.location?.href).href;
    const ok = await copyToClipboard(url);
    if (ok) props.onNotify?.('Preview URL copied — for a separate tab use ↗', 'success');
    else props.onNotify?.('Could not copy the preview URL', 'error');
  }

  // Did the iframe commit a document? An aborted nav stays on `about:blank`; the page's own address
  // has no `/preview/<port>/` (ADR-0690). A thrown SecurityError means it went cross-origin (committed).
  function committed(): boolean {
    if (previewUrl() === undefined) return false;
    try {
      return (frame?.contentWindow?.location.href ?? 'about:blank') !== 'about:blank';
    } catch {
      return true;
    }
  }

  // Re-probe/commit-check NOW when the live-port set updates (a dev-server
  // announce) — event-driven readiness; the poll interval is the fallback.
  let wakeWarmup: (() => void) | null = null;
  createEffect(() => {
    entries();
    wakeWarmup?.();
  });

  const asker = (entry: { readonly url: string; readonly port: number }) =>
    ({
      fetchImpl: (input, init) => fetch(input, init),
      serviceWorker: globalThis.navigator?.serviceWorker ?? null,
      previewPrefix: previewPrefixFromUrl(entry.url, entry.port),
      // A page that fails later (a compile error, then Reload) is a page still.
      onAnswer: (page) =>
        setAnswers((all) => new Map(all).set(entry.url, page || all.get(entry.url) === true)),
    }) satisfies Partial<PreviewAsker>;

  // The ports not shown are asked too, each on its own: one that compiles for long holds up no other.
  const asked = mapArray(
    () =>
      entries()
        .filter(({ port, url }) => port !== selectedEntry()?.port && !answers().has(url))
        .map(({ port }) => port),
    (port) => {
      const entry = untrack(entries).find((candidate) => candidate.port === port);
      let alive = entry !== undefined;
      let wake: (() => void) | undefined;
      onCleanup(() => {
        alive = false;
        wake?.(); // a hung request ends with the run
      });
      // Later: the port may be the one shown as this turn ends.
      queueMicrotask(() => {
        if (!alive || entry === undefined) return;
        void runPreviewAsk(entry.url, {
          ...asker(entry),
          armWake: () =>
            new Promise((resolve) => {
              wake = resolve;
            }),
          isAlive: () => alive,
        });
      });
    },
  );
  createEffect(asked);

  // (Re)run warm-up on port change or Reload retry. `alive` guards against a
  // stale loop writing state after unmount / a later run. Probe/navigate hook
  // semantics live in preview-panel-core.ts; this effect only binds them.
  createEffect(() => {
    const entry = selectedEntry();
    const url = entry?.url;
    retry();
    setPhase('starting');
    if (url === undefined || entry === undefined) {
      frame = undefined;
      wakeWarmup = null;
      return;
    }
    let alive = true;
    const answered = !asksAgain && untrack(answers).has(url);
    asksAgain = false;
    void runPreviewFrameWarmup(url, {
      ...asker(entry),
      answered,
      currentFrame: () => frame,
      remountFrame,
      committed,
      armWake: () =>
        new Promise<void>((resolve) => {
          wakeWarmup = resolve;
        }),
      fireWake: () => wakeWarmup?.(),
      isAlive: () => alive,
    }).then((result) => {
      if (result !== 'cancelled') setPhase(result);
    });
    onCleanup(() => {
      alive = false;
      wakeWarmup?.(); // release a warmup parked on wake() so it observes alive=false
    });
  });

  return (
    <section class="rf-pane rf-card" data-testid="preview">
      {/* Browser-frame chrome: traffic dots · address (lock + host + phase pill) · reload / open. */}
      <div class="rf-preview__chrome">
        <span class="rf-preview__dot" aria-hidden="true" />
        <span class="rf-preview__dot" aria-hidden="true" />
        <span class="rf-preview__dot" aria-hidden="true" />
        <div class="rf-preview__address">
          <Show
            when={selectedEntry() !== undefined}
            fallback={
              <>
                <span class="rf-preview__host">Waiting for preview</span>
                <PhasePill phase={phase} />
              </>
            }
          >
            <button
              type="button"
              class="rf-preview__copy"
              title="Copy preview URL"
              aria-label="Copy preview URL"
              onClick={() => void copyUrl()}
            >
              <Icon name="lock" size={11} />
              <span class="rf-preview__host">localhost:</span>
            </button>
            <span class="rf-preview__switcher-shell">
              <select
                class="rf-preview__switcher"
                aria-label="Preview server"
                value={selectedEntry()?.port ?? port()}
                onChange={(e) => {
                  const chosen = Number(e.currentTarget.value);
                  manualPort = chosen; // user-picked: new servers may not displace it
                  setPort(chosen);
                }}
              >
                <For each={entries()}>
                  {(e) => <option value={e.port}>{`${e.label} (:${e.port})`}</option>}
                </For>
              </select>
              <Icon name="chevron-down" size={12} class="rf-preview__switcher-caret" />
            </span>
            <PhasePill phase={phase} />
          </Show>
        </div>
        <Show when={selectedEntry() !== undefined}>
          <button
            type="button"
            class="rf-iconbtn"
            title="Reload preview"
            aria-label="Reload preview"
            onClick={reload}
          >
            <Icon name="rotate-ccw" size={14} />
          </button>
          <button
            type="button"
            class="rf-iconbtn"
            title="Open preview in new tab"
            aria-label="Open preview in new tab"
            onClick={openTab}
          >
            <Icon name="external-link" size={14} />
          </button>
        </Show>
      </div>
      <div class="rf-pane__body">
        <Show when={selectedEntry() !== undefined}>
          <Show keyed when={frameKey()}>
            {(_key) => (
              <iframe
                ref={frame}
                class="rf-preview__frame"
                src="about:blank"
                title={`Preview port ${String(selectedEntry()?.port)}`}
              />
            )}
          </Show>
        </Show>
        {(selectedEntry() === undefined || phase() === 'starting') && (
          <div
            class="rf-preview__empty"
            data-testid="preview-empty"
            aria-label="Starting dev server"
          >
            <span class="rf-preview__spinner" aria-hidden="true" />
            <span class="rf-preview__starting-label">Starting dev server…</span>
          </div>
        )}
        {selectedEntry() !== undefined && phase() === 'error' && (
          <div class="rf-preview__overlay">
            <p class="rf-preview__overlay-title">Preview couldn't load in-frame</p>
            <p class="rf-preview__overlay-body">
              The dev server is running (the route responds), but the in-page preview frame didn't
              commit. Try{' '}
              <button type="button" class="rf-linkbtn" onClick={reload}>
                Reload
              </button>{' '}
              or open{' '}
              <button type="button" class="rf-linkbtn" onClick={openTab}>
                a new tab
              </button>
              .
            </p>
          </div>
        )}
        {selectedEntry() !== undefined && phase() === 'unreachable' && (
          <div class="rf-preview__overlay">
            <p class="rf-preview__overlay-title">Dev server didn't come up</p>
            <p class="rf-preview__overlay-body">
              The preview route never answered OK on port {port()}. Check the terminal for errors,
              then{' '}
              <button type="button" class="rf-linkbtn" onClick={reload}>
                Reload
              </button>
              .
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function PhasePill(props: { phase: Accessor<Phase> }) {
  const label = (): string =>
    props.phase() === 'live' ? 'LIVE' : props.phase() === 'starting' ? 'STARTING' : 'OFF';
  const title = (): string =>
    props.phase() === 'live'
      ? 'Preview is live'
      : props.phase() === 'error'
        ? 'Preview unavailable — the frame did not commit'
        : props.phase() === 'unreachable'
          ? 'Preview unavailable — the dev server never answered OK'
          : 'Waiting for the dev server…';
  return (
    <span class="rf-preview__status" data-phase={props.phase()} title={title()}>
      <span class="rf-preview__status-dot" />
      {label()}
    </span>
  );
}
