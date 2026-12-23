import { holdLoop } from '../registry.ts';

/**
 * Answers every message of `channel` until the returned teardown, idempotent. A port can be given
 * up while a request is answered (`server.close()` in a handler, inside `answer` itself): the
 * channel, and the process, stay until that answer is out. `answer` returns undefined for a
 * message it ignores.
 */
export function answerUntilDrained(
  channel: BroadcastChannel,
  answer: (data: unknown) => Promise<void> | undefined,
): () => void {
  let torn = false;
  let answering = 0;
  const onMessage = async (event: MessageEvent): Promise<void> => {
    if (torn) return;
    const release = holdLoop();
    answering++;
    try {
      await answer(event.data);
    } finally {
      release();
      if (--answering === 0 && torn) channel.close();
    }
  };
  channel.addEventListener('message', onMessage);
  return () => {
    if (torn) return;
    torn = true;
    channel.removeEventListener('message', onMessage);
    if (answering === 0) channel.close();
  };
}
