/**
 * `NODE_V8_COVERAGE`: what `src/inspector_profiler.cc` of Node 24.16.0 writes for a process, or a
 * thread, as it ends and at `v8.takeCoverage()`. Part of `node-members.js`.
 */
import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { coverage } from '../module-loader/coverage-edits.ts';
import { startPreciseCoverage, stopPreciseCoverage, takePreciseCoverage } from './profiler.ts';

export interface CoveredProcess {
  /** Its end writes the last file. */
  readonly of: { readonly pid?: number };
  readonly vfs: FsSync;
  /** Absolute. */
  readonly directory: string;
  readonly threadId: () => number;
  /** `lib/internal/source_map/source_map_cache.js`'s. */
  readonly sourceMaps: () => object | undefined;
  readonly tell: (text: string) => void;
}

export function coverProcess(process: CoveredProcess): void {
  // The counters are one realm's.
  if (coverage.edits)
    throw new NotImplementedError('NODE_V8_COVERAGE', 'one measured program of a realm at a time');
  // Before the program: what a test makes of them is still there at its end.
  const { stringify } = JSON;
  const { now } = Date;
  const { max } = Math;
  const uptime = performance.now.bind(performance);
  const encoder = new TextEncoder();
  const encode = encoder.encode.bind(encoder);
  startPreciseCoverage(process.of);
  let last = 0;
  const { pid } = process.of;
  coverage.process = {
    write() {
      const { vfs, directory, threadId, sourceMaps, tell } = process;
      // Two of one millisecond are two files.
      last = max(now(), last + 1);
      const path = `${directory}/coverage-${pid}-${last}-${threadId()}.json`;
      try {
        const taken = {
          result: takePreciseCoverage(),
          timestamp: uptime() / 1000,
          'source-map-cache': sourceMaps(),
        };
        try {
          vfs.mkdirSync(directory, { recursive: true });
        } catch {} // The write says why.
        vfs.writeFileSync(path, encode(stringify(taken)));
      } catch (error) {
        tell(`${(error as { code?: string }).code}: Failed to write file ${path}\n`);
      }
    },
    stop() {
      stopPreciseCoverage();
      coverage.process = undefined;
    },
  };
}
