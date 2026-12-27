import type { EvalResult, RuntimeProgressEvent, TelemetrySnapshot } from './protocol.ts';

export type RuntimeEvent =
  | RuntimeProgressEvent
  | { readonly type: 'ready' }
  | { readonly type: 'stdout'; readonly chunk: string }
  | { readonly type: 'stderr'; readonly chunk: string }
  | { readonly type: 'result'; readonly result: EvalResult }
  /**
   * The Worker is gone. `exited`: with the program of `startBin`, which ended by itself with `exitCode`;
   * `error`: it crashed; `reset`: the host replaced it.
   */
  | {
      readonly type: 'exit';
      readonly reason: 'reset' | 'error' | 'exited';
      readonly exitCode?: number;
    }
  /** Divergence / NotImplemented telemetry snapshot from the worker (T15) — the
   * playground divergence panel (T16) subscribes via {@link RuntimeController.on}. */
  | { readonly type: 'diagnostic'; readonly payload: TelemetrySnapshot };
