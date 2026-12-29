/**
 * What crossed a channel, waited for by the frames themselves: a thread late by more than a timer runs it
 * ahead of them. `port1` is the process's end.
 */
const END = 'the last one';

/** What the process has sent, to the end: a mark behind it, or the channel closed. */
export const sent = ({ port1, port2 }: MessageChannel): Promise<unknown[]> =>
  new Promise((resolve) => {
    const frames: unknown[] = [];
    port2.onmessage = ({ data }) => (data === END ? resolve(frames) : frames.push(data));
    port2.addEventListener('close', () => resolve(frames));
    port1.postMessage(END);
  });

/** The process has read the next `count` frames: this listener is behind its own. */
export const read = ({ port1 }: MessageChannel, count = 1): Promise<void> =>
  new Promise((resolve, reject) => {
    let left = count;
    port1.addEventListener('message', () => --left === 0 && resolve());
    port1.addEventListener('close', () => reject(new Error(`closed, ${left} frames short`)));
  });
