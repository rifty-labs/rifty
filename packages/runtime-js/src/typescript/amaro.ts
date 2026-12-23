/**
 * `amaro.wasm`: the type stripper Node v24.16.0 carries (`deps/amaro`, swc), one file read by the
 * first TypeScript a program runs (ADR-0643). Its `rifty:lib` section is amaro's own JS.
 */
import { type AssetFile, loadAsset } from '../internal/asset-file.ts';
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
const FILE: AssetFile = { name: 'amaro.wasm', neededBy: 'TypeScript', sibling: amaroAssetUrl };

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
    return module.exports.transformSync;
  });
  return transformSync;
}
