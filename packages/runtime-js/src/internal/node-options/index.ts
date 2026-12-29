import { primordials } from '@riftydev/io';
import { nodeOptionsOver } from './from-file.ts';
import type { nodeOptions } from './options.ts';

let opened: typeof nodeOptions | undefined;
/** Node's option table and its parser; a file that did not load is asked for again. */
export function nodeOptionsFile(): typeof nodeOptions {
  opened ??= nodeOptionsOver({ primordials });
  return opened;
}
