/**
 * The end of a server's Worker is told with its exit code wherever the image of its files, or the
 * telling of its failure, throws. `self.close` and the post are the browser's boundary, supplied.
 */
import { constants } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Sent {
  readonly type: string;
  readonly chunk?: string;
  readonly activationState?: unknown;
}

const IMAGE = { cwd: '/app', bindings: [], vfsBackend: 'memory', files: [] } as const;
const NOT_KEPT = '[rifty] the files it wrote are not kept: ';
const fail = (error: unknown) => () => {
  throw error;
};

/** Where it throws: as the image is read, or as a message is posted. */
const points: Record<
  string,
  { image?: () => never; refuses?: (message: Sent) => boolean; told: string | null }
> = {
  'the image is read': { image: fail(new Error('no read')), told: 'no read' },
  'the image is cloned': { refuses: (m) => m.activationState !== undefined, told: 'refused' },
  'the reason is read': { image: fail(Object.create(null)), told: 'unknown error' },
  'the line is joined': {
    image: fail('x'.repeat(constants.MAX_STRING_LENGTH)),
    told: 'unknown error',
  },
  'the line with the reason is posted': {
    image: fail(new Error('no post')),
    refuses: (m) => m.chunk?.includes('no post') === true,
    told: 'unknown error',
  },
  'any line is posted': {
    image: fail(new Error('no read')),
    refuses: (m) => m.type === 'stderr',
    told: null,
  },
};

describe('[fault: torn-write] the end of a server whose files cannot be handed over', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function installed(refuses: (message: Sent) => boolean = () => false) {
    const nativeClose = vi.fn();
    vi.stubGlobal('self', { close: nativeClose, postMessage() {} });
    const { installToolchainCloseSignal } = await import('./no-coi-owner-close.ts');
    const sent: Sent[] = [];
    const close = installToolchainCloseSignal((message) => {
      if (refuses(message as Sent)) throw new Error('refused');
      sent.push(message as Sent);
    });
    return { close, sent, nativeClose };
  }
  const END = { type: 'toolchain-terminal', reason: 'closed', exitCode: 3 };

  for (const [point, { image, refuses, told }] of Object.entries(points))
    it(`is told with its code where it throws as ${point}`, async () => {
      const { close, sent, nativeClose } = await installed(refuses);
      try {
        close({ exitCode: 3 }, image ?? (() => IMAGE));
      } catch {} // where no line can be posted the throw goes on, after the end
      const line = told === null ? [] : [{ type: 'stderr', chunk: `${NOT_KEPT}${told}\n` }];
      expect(sent).toEqual([...line, END]);
      expect(nativeClose).toHaveBeenCalledTimes(1);
    });

  it('carries the files once where nothing throws', async () => {
    const { close, sent, nativeClose } = await installed();
    close({ exitCode: 3 }, () => IMAGE);
    close();
    expect(sent).toEqual([{ ...END, activationState: IMAGE }]);
    expect(nativeClose).toHaveBeenCalledTimes(2);
  });
});
