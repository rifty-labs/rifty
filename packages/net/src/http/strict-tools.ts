/** The way to `strict.ts`, with what it takes from the start bundle. */
import { NotImplementedError } from '@riftydev/io';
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
    }),
  );
