import { NotImplementedError } from '@riftydev/io';

const SAYS = 'rifty: ';
/** A native addon is machine code. A file rifty put in the place of one says why it is not there. */
export function addonRefusal(filename: string, read: () => Uint8Array): Error {
  let start = '';
  try {
    start = new TextDecoder().decode(read().subarray(0, 1000));
  } catch {
    // A hook called for a file that is not there.
  }
  return new NotImplementedError(
    'module-loader.native-addon',
    start.startsWith(SAYS)
      ? start.slice(SAYS.length).trim()
      : `cannot load native addon ${filename} in the browser runtime`,
  );
}
