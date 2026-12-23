/** `process.setSourceMapsEnabled()` and `sourceMapsEnabled`. Frames are not mapped yet: it says so. */
import { invalidArgType } from '../internal/node-received.ts';
import { nodeStartupOptions, tellUndelivered } from '../internal/node-startup-options.ts';

const TOLD = new Map([['process.setSourceMapsEnabled', 'stack traces are not mapped yet']]);

export function defineSourceMaps(process: { readonly stderr: { write(text: string): unknown } }) {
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
        if (enabled) tellUndelivered(TOLD, (text) => process.stderr.write(text));
      },
      writable: true,
      enumerable: true,
      configurable: true,
    },
  });
}
