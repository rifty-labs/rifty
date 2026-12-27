import { Show, createEffect, createSignal } from 'solid-js';
import type { TerminalPanel } from './TerminalPanel.tsx';

type Renderer = typeof TerminalPanel;
const [renderer, setRenderer] = createSignal<Renderer>();
let loading: Promise<void> | undefined;
const [failure, setFailure] = createSignal<string>();

// Share only the code. Each live session owns its mount, even across a switch
// that reuses the same tab id before the import settles.
export function warmTerminalPanel(): Promise<void> {
  loading ??= import('./TerminalPanel.tsx').then(
    (module) => {
      setRenderer(() => module.TerminalPanel);
    },
    (error: unknown) => {
      setFailure(
        `Terminal failed to load: ${error instanceof Error ? error.message : String(error)}. Reload the page to retry.`,
      );
    },
  );
  return loading;
}

// Publishing the component synchronously mounts the live tabs and binds their presenters.
export async function waitForTerminalPanel(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const ready = warmTerminalPanel();
  if (!signal) await ready;
  else {
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort);
    });
    try {
      await Promise.race([ready, cancelled]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  const message = failure();
  if (message) throw new Error(message);
}

export function TerminalSlot(props: Parameters<Renderer>[0]) {
  // A focus request made while downloading expires if the user moves elsewhere.
  let requestedFrom: Element | null = null;
  createEffect(() => {
    requestedFrom = !renderer() && props.focusEpoch ? document.activeElement : null;
  });
  return (
    <Show
      when={renderer()}
      keyed
      fallback={
        <Show when={failure()} fallback={<output>Loading terminal…</output>}>
          <span role="alert">{failure()}</span>
        </Show>
      }
    >
      {(Panel) => {
        const stale =
          requestedFrom && requestedFrom !== document.activeElement ? props.focusEpoch : 0;
        return <Panel {...props} focusEpoch={props.focusEpoch === stale ? 0 : props.focusEpoch} />;
      }}
    </Show>
  );
}
