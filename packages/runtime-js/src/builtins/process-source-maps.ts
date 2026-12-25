/**
 * `process.setSourceMapsEnabled()` and `sourceMapsEnabled`: the switch alone. Frames are not mapped
 * yet, and a process with its threads is told so once, by the option (`--enable-source-maps`) or here.
 */
import { invalidArgType } from '../internal/node-received.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';

export function defineSourceMaps(process: {
  emitWarning(message: string, options: { code: string }): void;
}): void {
  let given: boolean | undefined;
  Object.defineProperties(process, {
    sourceMapsEnabled: {
      get: () => given ?? nodeStartupOptions().sourceMaps,
      enumerable: true,
      configurable: true,
    },
    setSourceMapsEnabled: {
      value: function setSourceMapsEnabled(enabled: unknown): void {
        if (typeof enabled !== 'boolean')
          throw invalidArgType('"enabled" argument', 'of type boolean', enabled);
        given = enabled;
        if (!enabled || Atomics.exchange(nodeStartupOptions().mapsTold, 0, 1) === 1) return;
        process.emitWarning(
          'process.setSourceMapsEnabled: stack traces are not mapped yet, they show the code as it ran',
          { code: 'RIFTY_SOURCE_MAPS' },
        );
      },
      writable: true,
      enumerable: true,
      configurable: true,
    },
  });
}
