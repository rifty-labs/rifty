import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import type { TransformSourceHook } from './esm-job-types.ts';
import type { ModuleLoaderOptions } from './loader-types.ts';
import { SourceMapRegistry, extractInlineSourceMap } from './source-maps.ts';

/**
 * One loader generation's results of the caller's `transformSource`: a real provider can be
 * expensive. Kept by id and checked against the text, so an in-place edit at the same path cannot
 * serve a stale transform.
 */
export function createSourceTransformCache(opts: Pick<ModuleLoaderOptions, 'transformSource'>): {
  readonly sourceMaps: SourceMapRegistry;
  readonly transform: TransformSourceHook | undefined;
  /** One file's, or every one. */
  forget(id?: string): void;
} {
  const cache = new Map<string, { readonly source: string; readonly code: string }>();
  const sourceMaps = new SourceMapRegistry();
  const transform: TransformSourceHook | undefined =
    opts.transformSource &&
    (async (req) => {
      const hit = cache.get(req.id);
      if (hit?.source === req.source) return hit.code;
      // ADR-0594: the job's one async load step is host work; only it holds the loop.
      keepaliveRef();
      let out: string;
      try {
        out = await opts.transformSource!(req);
      } finally {
        keepaliveUnref();
      }
      const extracted = extractInlineSourceMap(out);
      if (extracted.map) sourceMaps.set(req.id, extracted.map);
      else sourceMaps.delete(req.id);
      cache.set(req.id, { source: req.source, code: extracted.code });
      return extracted.code;
    });
  return {
    sourceMaps,
    transform,
    forget(id) {
      if (id === undefined) {
        cache.clear();
        sourceMaps.clear();
      } else {
        cache.delete(id);
        sourceMaps.delete(id);
      }
    },
  };
}
