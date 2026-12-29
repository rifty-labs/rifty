import { NotImplementedError } from '@riftydev/io';

const SAYS = 'rifty: ';
/** A native addon is machine code. A file rifty put in the place of one says why it is not there. */
export function addonRefusal(filename: string, content?: Uint8Array): Error {
  const start = content && new TextDecoder().decode(content.subarray(0, 1000));
  return new NotImplementedError(
    'module-loader.native-addon',
    start?.startsWith(SAYS)
      ? start.slice(SAYS.length).trim()
      : `cannot load native addon ${filename} in the browser runtime`,
  );
}
