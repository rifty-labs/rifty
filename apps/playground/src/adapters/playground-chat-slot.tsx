// +chat's slot. The chat is a lazy chunk (ADR-0427) with no latency bound (on CI's dev server a
// ~45-module import chain, 4.9 s): the click opens the panel at once, `loading` until the chunk
// arrives, and a chunk that fails to load is named there — never a click answered by nothing.
import { type JSX, Suspense, createEffect, createSignal, lazy } from 'solid-js';
import type { AiChatPanel as LoadedPanel } from '../ai/AiChatPanel.tsx';
import { Icon } from '../components/icons.tsx';
import './playground-chat-slot.css';

type ChatPanelProps = Parameters<typeof LoadedPanel>[0];

const AiChatPanel = lazy(() =>
  import('../ai/AiChatPanel.tsx').then(
    (module) => ({ default: module.AiChatPanel }),
    // kept as the module's answer, as a loaded chunk would be: reopening shows it again
    (error: unknown) => ({
      default: (props: ChatPanelProps) => {
        props.onStatus('load-failed');
        return (
          <ChatShell status="load-failed" onClose={props.onClose}>
            <p class="rf-ai__error" role="alert">
              Chat failed to load: {error instanceof Error ? error.message : String(error)}. Reload
              the page to retry.
            </p>
          </ChatShell>
        );
      },
    }),
  ),
);

function ChatShell(props: {
  status: 'loading' | 'load-failed';
  onClose: () => void;
  children?: JSX.Element;
}) {
  return (
    <>
      <header class="rf-ai__head">
        <div>
          <strong>Chat</strong>
          <span class="rf-ai__status" data-testid="ai-status">
            {props.status === 'loading' ? 'loading…' : 'failed to load'}
          </span>
        </div>
        <button
          type="button"
          class="rf-iconbtn"
          aria-label="Close chat"
          title="Close chat"
          onClick={props.onClose}
        >
          <Icon name="x" size={17} />
        </button>
      </header>
      {props.children}
    </>
  );
}

export function ChatPanelSlot(
  props: Omit<ChatPanelProps, 'openedFrom' | 'onStatus'> & { visible: boolean },
) {
  const openedFrom = document.activeElement;
  let previous: HTMLElement | undefined;
  createEffect((visible: boolean | undefined) => {
    if (props.visible && visible === false) previous?.focus({ preventScroll: true });
    return props.visible;
  });
  const [status, setStatus] = createSignal('loading');
  function close() {
    props.onClose();
    if (openedFrom instanceof HTMLElement) openedFrom.focus({ preventScroll: true });
  }
  // Keep the grid item mounted while the lazy panel replaces its contents.
  return (
    <section
      class="rf-ai rf-card"
      hidden={!props.visible}
      onFocusIn={(e) => {
        if (e.target instanceof HTMLElement) previous = e.target;
      }}
      data-testid="ai-panel"
      data-status={status()}
      aria-busy={status() === 'loading' ? 'true' : undefined}
      aria-label="AI agent chat"
    >
      <Suspense
        fallback={
          <ChatShell status="loading" onClose={close}>
            <p class="rf-ai__notice">Loading chat…</p>
          </ChatShell>
        }
      >
        <AiChatPanel {...props} openedFrom={openedFrom} onClose={close} onStatus={setStatus} />
      </Suspense>
    </section>
  );
}
