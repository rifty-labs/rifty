/** The way to `strict.ts`, with what it takes from the start bundle. */
import { NotImplementedError, deferTick } from '@riftydev/io';
import { setTimeout } from '@riftydev/io/internal';
import { headerIn } from '../port-exchange.ts';
import { isHttpToken, parseError } from './client-headers.ts';
import { KNOWN_METHODS } from './methods.ts';
import { Reply } from './reply.ts';

export const strict = () =>
  import('./strict.ts').then(({ strictOver }) =>
    strictOver({
      methods: KNOWN_METHODS,
      parseError,
      isHttpToken,
      headerIn,
      Reply,
      NotImplementedError,
      setTimeout,
    }),
  );

/**
 * `use` takes what `judge` finds, or why the file did not load. In a tick of its own: what the program's
 * listeners throw there is its uncaught error, no rejection.
 */
export function judged(
  judge: (rules: Awaited<ReturnType<typeof strict>>) => Error | undefined,
  use: (error?: Error) => void,
): void {
  void strict()
    .then(judge, (error: Error) => error)
    .then((error) => deferTick(() => use(error)));
}
