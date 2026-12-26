/** `process.setSourceMapsEnabled()` and `sourceMapsEnabled`, over `module`'s own support (Node). */
import { getSourceMapsSupport, setSourceMapsEnabled as setEnabled } from '../source-maps/index.ts';

export function defineSourceMaps(process: object): void {
  Object.defineProperties(process, {
    sourceMapsEnabled: {
      get: () => getSourceMapsSupport().enabled,
      enumerable: true,
      configurable: true,
    },
    setSourceMapsEnabled: {
      value: function setSourceMapsEnabled(enabled: unknown): void {
        setEnabled(enabled);
      },
      writable: true,
      enumerable: true,
      configurable: true,
    },
  });
}
