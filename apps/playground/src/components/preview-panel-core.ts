/**
 * PreviewPanel core (epic playground-testable-core): the effect-free preview
 * glue extracted from PreviewPanel.tsx so node vitest can drive it — semantic
 * URL forwarding, open-tab routing, and the concrete warm-up hooks (fetch probe,
 * fresh-frame navigation) fed to the runPreviewWarmup state machine. The
 * component keeps only the DOM/signal bindings (iframe ref, keyed remount,
 * phase signal) and passes them in as a PreviewFrameHost.
 */
import { DEFAULT_PREVIEW_PREFIX, normalizePreviewPrefix } from '@riftydev/io';
import {
  type SwTokenContainer,
  getSwTransportErrorToken,
  verifyPreviewUpstreamResponse,
} from '@riftydev/service-worker';
import {
  type PreviewLatePhase,
  type PreviewWarmupConfig,
  type PreviewWarmupResult,
  runPreviewWarmup,
} from './preview-warmup.ts';

// Warm-up budget spans a Real Vite npm install + boot (ADR-0076/0077); a down
// dev server is `unreachable` after it, still probed. Per-probe cap keeps a hung
// probe (worker not serving yet) from blocking the poll loop: the next one goes
// beside it, or past the budget instead of it.
export const PREVIEW_WARMUP_CONFIG: PreviewWarmupConfig = {
  warmupTimeoutMs: 90_000,
  warmupIntervalMs: 400,
  probeTimeoutMs: 4_000,
  commitTimeoutMs: 4_000,
  commitIntervalMs: 200,
};

/** ↗ action consumes the exact URL already admitted by PreviewRegistry. */
export function openPreviewTab(
  url: string,
  onOpenTab: ((url: string) => void) | undefined,
  openWindow: (url: string, target: string) => void,
): void {
  if (onOpenTab) {
    onOpenTab(url);
    return;
  }
  openWindow(url, '_blank');
}

/** What of a port the panel asks for, and how it asks again. */
export interface PreviewAsker {
  readonly fetchImpl: typeof fetch;
  /** Arm a one-shot readiness wake (dev-server announce / frame load). */
  readonly armWake: () => Promise<void>;
  readonly isAlive: () => boolean;
  /** Controlling SW container used to verify/refresh the per-SW-instance nonce on ambiguous 502/503 markers. */
  readonly serviceWorker?: SwTokenContainer | null;
  /** Expected preview pathname prefix (defaults to prefix parsed from `url`, else `/preview/`). */
  readonly previewPrefix?: string;
  /** The program answered: with a page, or with something else. */
  readonly onAnswer?: (page: boolean) => void;
}

/** Of the ports in the order they opened, the newest that serves a page, or the newest while none does. */
export function newestPreview<T extends { readonly url: string }>(
  opened: readonly T[],
  answers: ReadonlyMap<string, boolean>,
): T | undefined {
  return opened.filter(({ url }) => answers.get(url) === true).at(-1) ?? opened.at(-1);
}

export interface PreviewFrameLike {
  addEventListener(type: 'load', listener: () => void, options: { once: boolean }): void;
  src: string;
}

/** Component-side bindings for one warm-up run. */
export interface PreviewFrameHost extends PreviewAsker {
  /** The port has answered before: it is not asked again. */
  readonly answered?: boolean;
  /** Live iframe ref; undefined between remount and the keyed re-ref. */
  readonly currentFrame: () => PreviewFrameLike | undefined;
  /** Drop + recreate the iframe (keyed epoch bump) so the SW controls the
   * fresh document from its first request (ADR-0074). */
  readonly remountFrame: () => void;
  /** Did the iframe commit a document at the preview URL? */
  readonly committed: () => boolean;
  /** The server or its document is later than the limit; the run goes on. */
  readonly late: (phase: PreviewLatePhase) => void;
  readonly fireWake: () => void;
}

export function previewPrefixFromUrl(url: string, port?: number): string {
  try {
    const pathname = new URL(url, 'http://localhost').pathname;
    if (port !== undefined) {
      const seg = `/${String(port)}`;
      let from = pathname.length;
      while (from >= 0) {
        const idx = pathname.lastIndexOf(seg, from);
        if (idx === -1) break;
        const end = idx + seg.length;
        if (end === pathname.length || pathname[end] === '/') {
          return normalizePreviewPrefix(pathname.slice(0, idx + 1));
        }
        from = idx - 1;
      }
    }
    const rootMatch = /^(.*\/)\d+\/?$/.exec(pathname);
    if (rootMatch?.[1]) return normalizePreviewPrefix(rootMatch[1]);
    const subMatch = /^(.*?\/)\d+\//.exec(pathname);
    if (subMatch?.[1]) return normalizePreviewPrefix(subMatch[1]);
  } catch {
    // Fall back to default preview prefix.
  }
  return DEFAULT_PREVIEW_PREFIX;
}

/** A document's Accept: a root may answer a page only to it, as to the frame. */
const DOCUMENT_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

/** One GET of the preview: whether the program answered. */
async function ask(url: string, host: PreviewAsker, signal: AbortSignal): Promise<boolean> {
  try {
    // Assumes preview URLs are SW-controlled so only rifty-synthesized 502/503s carry the active SW's nonce.
    const controllerBefore = host.serviceWorker?.controller ?? null;
    const cachedTokenBefore = getSwTransportErrorToken(controllerBefore);
    const res = await host.fetchImpl(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { accept: DOCUMENT_ACCEPT },
      signal,
    });
    await res.body?.cancel().catch(() => {});
    const answered = await verifyPreviewUpstreamResponse(res, {
      ...(host.serviceWorker === undefined
        ? {}
        : {
            container: host.serviceWorker,
            controllerBefore,
            cachedTokenBefore,
            previewPrefix: host.previewPrefix ?? previewPrefixFromUrl(url),
          }),
      signal,
    });
    if (answered && host.isAlive())
      host.onAnswer?.(
        res.status < 400 && /^text\/html\s*(;|$)/i.test(res.headers.get('content-type') ?? ''),
      );
    return answered;
  } catch {
    return false; // server/SW not ready, or probe aborted — keep polling
  }
}

const warmupClock = {
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done);
    }),
  now: Date.now,
};

/** Asks a port that is not shown until it answers, as long as the shown one is asked. */
export async function runPreviewAsk(
  url: string,
  host: PreviewAsker,
  cfg: PreviewWarmupConfig = PREVIEW_WARMUP_CONFIG,
): Promise<void> {
  await runPreviewWarmup(
    {
      probe: (signal) => ask(url, host, signal),
      navigate: async () => {},
      committed: () => true,
      late: () => {}, // the panel tells of the shown port only
      wake: host.armWake,
      ...warmupClock,
    },
    cfg,
    host.isAlive,
  );
}

/** One warm-up run: probe the route, then navigate a FRESH frame and confirm
 * the document committed. Hook semantics live here; the loop in runPreviewWarmup. */
export function runPreviewFrameWarmup(
  url: string,
  host: PreviewFrameHost,
  cfg: PreviewWarmupConfig = PREVIEW_WARMUP_CONFIG,
): Promise<PreviewWarmupResult> {
  return runPreviewWarmup(
    {
      probe: async (signal) => host.answered || (await ask(url, host, signal)),
      // Route reachable — remount so the SW controls the document, then load.
      // The fresh frame's load event wakes the commit check (cross-browser:
      // fast where the nav commits, `late` where it aborts or the server is slow).
      // Of this run only: the frame stays while the next run probes, and a wake there
      // aborts the probe.
      navigate: async () => {
        if (!host.currentFrame()) return;
        host.remountFrame();
        await new Promise((r) => setTimeout(r, 0));
        const nextFrame = host.currentFrame();
        if (!host.isAlive() || !nextFrame) return;
        nextFrame.addEventListener('load', () => host.isAlive() && host.fireWake(), { once: true });
        nextFrame.src = url;
      },
      committed: host.committed,
      late: host.late,
      wake: host.armWake,
      ...warmupClock,
    },
    cfg,
    host.isAlive,
  );
}
