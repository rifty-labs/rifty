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
// dev server is `unreachable` after it, still probed. Per-probe cap keeps a 30 s
// cross-realm preview-bridge timeout (worker not serving yet) from blocking
// the poll loop — abort and re-probe instead.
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

export interface PreviewFrameLike {
  addEventListener(type: 'load', listener: () => void): void;
  src: string;
}

/** Component-side bindings for one warm-up run. */
export interface PreviewFrameHost {
  readonly fetchImpl: typeof fetch;
  /** Live iframe ref; undefined between remount and the keyed re-ref. */
  readonly currentFrame: () => PreviewFrameLike | undefined;
  /** Drop + recreate the iframe (keyed epoch bump) so the SW controls the
   * fresh document from its first request (ADR-0074). */
  readonly remountFrame: () => void;
  /** Did the iframe commit a document at the preview URL? */
  readonly committed: () => boolean;
  /** The server or its document is later than the limit; the run goes on. */
  readonly late: (phase: PreviewLatePhase) => void;
  /** Arm a one-shot readiness wake (dev-server announce / frame load). */
  readonly armWake: () => Promise<void>;
  readonly fireWake: () => void;
  readonly isAlive: () => boolean;
  /** Controlling SW container used to verify/refresh the per-SW-instance nonce on ambiguous 502/503 markers. */
  readonly serviceWorker?: SwTokenContainer | null;
  /** Expected preview pathname prefix (defaults to prefix parsed from `url`, else `/preview/`). */
  readonly previewPrefix?: string;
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

/** One warm-up run: probe the route, then navigate a FRESH frame and confirm
 * the document committed. Hook semantics live here; the loop in runPreviewWarmup. */
export function runPreviewFrameWarmup(
  url: string,
  host: PreviewFrameHost,
  cfg: PreviewWarmupConfig = PREVIEW_WARMUP_CONFIG,
): Promise<PreviewWarmupResult> {
  const expectedPrefix = host.previewPrefix ?? previewPrefixFromUrl(url);
  return runPreviewWarmup(
    {
      // Assumes preview URLs are SW-controlled so only rifty-synthesized 502/503s carry the active SW's nonce.
      probe: async (signal) => {
        try {
          const controllerBefore = host.serviceWorker?.controller ?? null;
          const cachedTokenBefore = getSwTransportErrorToken(controllerBefore);
          const res = await host.fetchImpl(url, { method: 'GET', cache: 'no-store', signal });
          await res.body?.cancel().catch(() => {});
          return await verifyPreviewUpstreamResponse(res, {
            ...(host.serviceWorker === undefined
              ? {}
              : {
                  container: host.serviceWorker,
                  controllerBefore,
                  cachedTokenBefore,
                  previewPrefix: expectedPrefix,
                }),
            signal,
          });
        } catch {
          return false; // server/SW not ready, or probe aborted — keep polling
        }
      },
      // Route reachable — remount so the SW controls the document, then load.
      // The fresh frame's load event wakes the commit check (cross-browser:
      // fast where the nav commits, `late` where it aborts or the server is slow).
      // Every load: the first may be the blank page's own. Of this run only: the frame stays
      // while the next run probes, and a wake there aborts the probe.
      navigate: async () => {
        if (!host.currentFrame()) return;
        host.remountFrame();
        await new Promise((r) => setTimeout(r, 0));
        const nextFrame = host.currentFrame();
        if (!host.isAlive() || !nextFrame) return;
        nextFrame.addEventListener('load', () => {
          if (host.isAlive()) host.fireWake();
        });
        nextFrame.src = url;
      },
      committed: host.committed,
      late: host.late,
      wake: host.armWake,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: Date.now,
    },
    cfg,
    host.isAlive,
  );
}
