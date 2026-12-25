import { typeScriptAvailable } from '../typescript/amaro.ts';

/** `process.features`: Node's accessors, at Node 24's defaults (`--[no-]require-module`, `--[no-]strip-types`). */
export const processFeatures = () => ({
  get require_module(): boolean {
    return true;
  },
  get typescript(): 'strip' | false {
    return typeScriptAvailable ? 'strip' : false;
  },
});
