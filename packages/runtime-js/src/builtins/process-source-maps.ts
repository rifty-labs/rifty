/**
 * `process.setSourceMapsEnabled()` and `sourceMapsEnabled`: the switch alone. Frames are not mapped
 * yet, and a process with its threads is told so once, by the option (`--enable-source-maps`) or here.
 */
import { invalidArgType } from '../internal/node-received.ts';
import { nodeStartupOptions, tellsOfMaps } from '../internal/node-startup-options.ts';

export function defineSourceMaps(process: {
  emitWarning(message: string, options: { code: string }): void;
}): void {
  Object.defineProperties(process, {
    sourceMapsEnabled: {
      get: () => nodeStartupOptions().sourceMaps,
      enumerable: true,
      configurable: true,
    },
    setSourceMapsEnabled: {
      value: function setSourceMapsEnabled(enabled: unknown): void {
        if (typeof enabled !== 'boolean')
          throw invalidArgType('"enabled" argument', 'of type boolean', enabled);
        nodeStartupOptions().sourceMaps = enabled;
        if (!enabled || !tellsOfMaps()) return;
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
