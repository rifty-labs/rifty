/**
 * `amaro.wasm`: the type stripper Node v24.16.0 carries (`deps/amaro`, swc), one file read by the
 * first TypeScript a program runs (ADR-0680). Its `rifty:lib` section is amaro's own JS.
 */
import { type AssetFile, atLoad, loadAsset } from '../internal/asset-file.ts';
import { HostFunction } from '../internal/host-function.ts';
import { amaroAssetUrl } from './generated/asset-url.ts';

export interface AmaroOptions {
  readonly mode: 'strip-only' | 'transform';
  readonly sourceMap: boolean;
  readonly filename: string;
}
type TransformSync = (
  source: string,
  options: AmaroOptions,
) => { readonly code: string; readonly map?: string };

const { Module } = WebAssembly;
const { customSections } = Module;
const HostTextDecoder = TextDecoder;
const HostTextEncoder = TextEncoder;
const FILE: AssetFile = {
  name: 'amaro.wasm',
  neededBy: 'TypeScript',
  sibling: atLoad(amaroAssetUrl),
};

/** False in the isolate guest, whose build replaces this module: it has no file or network. */
export const typeScriptAvailable: boolean = true;

let transformSync: TransformSync | undefined;
/** Loads the file on the first call; a failure is not kept: the next call reads again. */
export function amaro(): TransformSync {
  transformSync ??= loadAsset(FILE, (bytes) => {
    const wasmModule = new Module(bytes);
    const [lib] = customSections(wasmModule, 'rifty:lib');
    if (lib === undefined) throw new Error('not the amaro module');
    const module = { exports: {} as { transformSync: TransformSync } };
    const evaluate = new HostFunction(
      'module',
      'require',
      'wasmModule',
      new HostTextDecoder().decode(lib),
    );
    evaluate(
      module,
      () => ({ TextDecoder: HostTextDecoder, TextEncoder: HostTextEncoder }),
      wasmModule,
    );
    const { transformSync: transform } = module.exports;
    return (source, options) => {
      try {
        return transform(source, options);
      } catch (thrown) {
        // No refusal: the wasm broke down and stays broken. Node's process ends with it, a realm
        // may run the next program.
        if ((thrown as { code?: unknown } | undefined)?.code === undefined)
          transformSync = undefined;
        throw thrown;
      }
    };
  });
  return transformSync;
}
