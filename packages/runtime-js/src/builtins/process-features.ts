import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { typeScriptAvailable } from '../typescript/amaro.ts';

/** `process.features`: Node's accessors, `--[no-]require-module` at its default. */
export const processFeatures = () => ({
  get require_module(): boolean {
    return true;
  },
  get typescript(): 'strip' | 'transform' | false {
    const { stripTypes, transformTypes } = nodeStartupOptions();
    return typeScriptAvailable && (transformTypes ? 'transform' : stripTypes && 'strip');
  },
});
