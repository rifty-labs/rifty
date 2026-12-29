/**
 * A page's `BroadcastChannel`s, kept by a small Worker of its own (ADR-0739). Chromium loses the messages of
 * a channel that come to a page while a debugger pauses it; it loses none of a Worker's, nor what that one
 * posts to the page. One ear a page: from its first bridge until the last one and its exchanges are over.
 */
import { openHostBroadcastChannel } from '@riftydev/io';
import { type FrameChannel, openFramesBy } from './port-knock.ts';

/** The page's word: opens `name`, posts `frame`, has `echo` back, closes; without an `id` the ear may go. */
type Word =
  | { readonly id: number; readonly name: string }
  | { readonly id: number; readonly frame: unknown }
  | { readonly id: number; readonly echo: true }
  | { readonly id?: number };

const EAR = `const kept = new Map();
onmessage = ({ data: word }) => {
  const { id, name } = word;
  if (id === undefined) return close();
  if (name !== undefined) {
    const channel = new BroadcastChannel(name);
    channel.onmessage = ({ data }) => {
      const bytes = data?.data?.buffer;
      postMessage([id, data], bytes instanceof ArrayBuffer ? [bytes] : []);
    };
    kept.set(id, channel);
  } else if ('frame' in word) kept.get(id).postMessage(word.frame);
  else if (word.echo) postMessage([id]);
  else {
    kept.get(id).close();
    kept.delete(id);
  }
};
postMessage(0);`;

/** Of a Worker that says neither that it runs nor that it cannot. Second by second: a pause takes one of them. */
const SILENT_SECONDS = 5;

let ids = 0;
let current: Ear | undefined;

class Ear {
  /** Bridges and open channels. */
  #needs = 0;
  readonly #channels = new Map<number, EventTarget>();
  #worker: Worker | undefined;
  /** Settles once it is known who hears. */
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.#start().catch((error) => {
      this.#worker?.terminate();
      this.#worker = undefined;
      console.warn(
        '[rifty/net] The preview has no Worker of its own: a page paused by a debugger loses messages of its servers.',
        error,
      );
    });
  }

  async #start(): Promise<void> {
    const url = URL.createObjectURL(new Blob([EAR], { type: 'text/javascript' }));
    try {
      const worker = new Worker(url, { name: 'rifty preview' });
      this.#worker = worker;
      await new Promise<void>((resolve, reject) => {
        worker.onmessage = () => resolve();
        // Of a policy that forbids it Chromium tells no more here: that is in its console.
        worker.onerror = ({ message }) => reject(new Error(message || 'refused by the browser'));
        const wait = (left: number): void => {
          if (left) setTimeout(wait, 1000, left - 1);
          else reject(new Error(`silent for ${SILENT_SECONDS} s`));
        };
        wait(SILENT_SECONDS);
      });
      worker.onmessage = ({ data: [id, ...said] }: MessageEvent<[number, unknown?]>) => {
        const event = said.length
          ? new MessageEvent('message', { data: said[0] })
          : new Event('echo');
        this.#channels.get(id)?.dispatchEvent(event);
      };
      openFramesBy(this.#open);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  need(): () => void {
    this.#needs++;
    let needed = true;
    return () => {
      if (!needed) return;
      needed = false;
      // What refused one Worker refuses the next: it stays, and is told of once.
      if (--this.#needs > 0 || !this.#worker) return;
      current = undefined;
      openFramesBy(openHostBroadcastChannel);
      // It ends itself, behind the last frames.
      this.#say({});
    };
  }

  #say(word: Word): void {
    this.#worker?.postMessage(word);
  }

  readonly #open = (name: string): FrameChannel => {
    const id = ++ids;
    const done = this.need();
    const target = new EventTarget();
    this.#channels.set(id, target);
    this.#say({ id, name });
    return Object.assign(target, {
      postMessage: (frame: unknown) => this.#say({ id, frame }),
      // Of a closed one never: nobody waits any more.
      settled: () =>
        new Promise<void>((resolve) => {
          target.addEventListener('echo', () => resolve(), { once: true });
          this.#say({ id, echo: true });
        }),
      close: () => {
        if (!this.#channels.delete(id)) return;
        this.#say({ id });
        done();
      },
    });
  };
}

/** Of a request, until its channels are open: its bridge, which has the ear, may be disposed meanwhile. */
export const needEar = (): (() => void) => current?.need() ?? (() => {});

/** Before the bridge's first frame: an exchange goes one way from its start to its end. */
export async function holdEar(): Promise<() => void> {
  // A Worker and Node lose nothing.
  if (typeof document === 'undefined') return () => {};
  current ??= new Ear();
  const release = current.need();
  await current.ready;
  return release;
}
