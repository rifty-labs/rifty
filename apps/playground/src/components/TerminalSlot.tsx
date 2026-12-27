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
        `Terminal failed to load: ${error instanceof Error ? error.message : String(error)}. Back up unsaved or in-memory work before reloading to retry.`,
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

type SlotProps = Omit<Parameters<Renderer>[0], 'focusRequest'> & { focusEpoch?: number };

export function TerminalSlot(props: SlotProps) {
  // Remember where focus was requested, even if the renderer is still loading.
  const [focusRequest, setFocusRequest] = createSignal<{ from: Element | null }>();
  createEffect(() => {
    setFocusRequest(props.focusEpoch ? { from: document.activeElement } : undefined);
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
      {(Panel) => <Panel {...props} focusRequest={focusRequest()} />}
    </Show>
  );
}
