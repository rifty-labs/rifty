import { NotImplementedError, primordials } from '@riftydev/io';
import { Parser, getLineInfo, parse, tokTypes, tokenizer } from 'acorn';
import { HostFunction } from '../host-function.ts';
import { nodeOptionsOver } from './from-file.ts';
import type { nodeOptions } from './options.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  primordials,
  NotImplementedError,
  Parser,
  getLineInfo,
  parse,
  tokTypes,
  tokenizer,
  HostFunction,
};

let opened: typeof nodeOptions | undefined;
/** Node's option table and its parser; a file that did not load is asked for again. */
export function nodeOptionsFile(): typeof nodeOptions {
  opened ??= nodeOptionsOver(host);
  return opened;
}
