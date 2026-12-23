import type { RuntimeEvent } from './host.ts';

/**
 * A failed `startBin` tells what the bin printed: `stdout` and `stderr` on the error, and, where
 * the bin's end is the error, its stderr in the message (as `child_process.exec`'s).
 */
export async function withPrintedOutput<T>(
  on: (handler: (event: RuntimeEvent) => void) => () => void,
  start: () => Promise<T>,
): Promise<T> {
  const printed = { stdout: '', stderr: '' };
  const detach = on((event) => {
    if (event.type === 'stdout' || event.type === 'stderr') printed[event.type] += event.chunk;
  });
  try {
    return await start();
  } catch (failure) {
    const error = failure as Error;
    if (error.name === 'SandboxResidentExitError' && printed.stderr !== '')
      error.message += `\n${printed.stderr.trimEnd()}`;
    throw Object.assign(error, printed);
  } finally {
    detach();
  }
}
