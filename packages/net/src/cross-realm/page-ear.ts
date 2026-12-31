/**
 * A page's `BroadcastChannel`s, kept by a small Worker of its own (ADR-0740). Chromium loses the messages of
 * a channel that come to a page while a debugger pauses it; it loses none of a Worker's, nor what that one
 * posts to the page. One ear a page: from its first bridge until the last one and its exchanges are over.
 */
import { openHostBroadcastChannel } from '@riftydev/io';
import { clearInterval, setInterval } from '@riftydev/io/internal/timers';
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

const SILENT_SECONDS = 5;
/** Rejects where the Worker does not answer. Second by second: a pause of the page takes one of them. */
const answered = (
  listen: (heard: () => void, failed: (error: Error) => void, talks: () => void) => void,
) =>
  new Promise<void>((resolve, reject) => {
    let left = SILENT_SECONDS;
    const clock = setInterval(() => {
      if (--left === 0) failed(new Error(`silent for ${SILENT_SECONDS} s`));
    }, 1000);
    const failed = (error: Error): void => {
      clearInterval(clock);
      reject(error);
    };
    listen(resolve, failed, () => {
      left = SILENT_SECONDS;
    });
  });

/** A wait for an echo: its own came, or one ahead of it. */
interface Wait {
  readonly heard: () => void;
  readonly talks: () => void;
}

let ids = 0;
let current: Ear | undefined;

class Ear {
  /** Bridges and open channels. */
  #needs = 0;
  /** Bridges' channels, each with its waits for an echo: the Worker answers them in turn. */
  readonly #channels = new Map<number, { target: EventTarget; waits: Wait[] }>();
  #worker: Worker | undefined;
  /** Settles once it is known who hears. */
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.#start().catch(this.#lost);
  }

  /** From here on the page hears for itself. */
  readonly #lost = (error: unknown): void => {
    this.#worker?.terminate();
    this.#worker = undefined;
    openFramesBy(openHostBroadcastChannel);
    console.warn(
      '[rifty/net] The preview has no Worker of its own: a page paused by a debugger loses messages of its servers.',
      error,
    );
  };

  async #start(): Promise<void> {
    const url = URL.createObjectURL(new Blob([EAR], { type: 'text/javascript' }));
    try {
      const worker = new Worker(url, { name: 'rifty preview' });
      this.#worker = worker;
      await answered((heard, failed) => {
        worker.onmessage = heard;
        // Of a policy that forbids it Chromium tells no more here: that is in its console.
        worker.onerror = ({ message }) => failed(new Error(message || 'refused by the browser'));
      });
      worker.onmessage = ({ data: [id, ...said] }: MessageEvent<[number, unknown?]>) => {
        const channel = this.#channels.get(id);
        if (said.length)
          channel?.target.dispatchEvent(new MessageEvent('message', { data: said[0] }));
        else {
          channel?.waits.shift()?.heard();
          // The page is behind, its Worker is not silent.
          for (const { talks } of channel?.waits ?? []) talks();
        }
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
    const waits: Wait[] = [];
    this.#channels.set(id, { target, waits });
    this.#say({ id, name });
    return Object.assign(target, {
      postMessage: (frame: unknown) => this.#say({ id, frame }),
      settled: async () => {
        if (!this.#channels.has(id)) return;
        // Its own echo: an earlier one is of what the Worker had heard before.
        const echo = answered((heard, _, talks) => {
          waits.push({ heard, talks });
          this.#say({ id, echo: true });
        });
        await echo.catch((error) => {
          if (this.#worker) this.#lost(error);
        });
      },
      close: () => {
        if (!this.#channels.delete(id)) return;
        for (const { heard } of waits.splice(0)) heard();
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
