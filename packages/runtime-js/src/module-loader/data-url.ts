/**
 * `import` of a `data:` URL, and of what such a module names (Node 24.16.0 `esm/load.js`, `esm/get_format.js`,
 * `esm/resolve.js`): the URL is the module's id and name, its text comes with it.
 */
import { isBuiltinSpecifier, primordials } from '@riftydev/io';
import { URLConstructor } from '../internal/posix-file-url.ts';
import {
  ERR_INVALID_URL,
  ERR_UNKNOWN_MODULE_FORMAT,
  ERR_UNSUPPORTED_RESOLVE_REQUEST,
} from './module-url-errors.ts';
import { type ModuleKind, type ResolvedModule, moduleTexts } from './resolved-module-read.ts';

const { RegExpPrototypeExec: exec } = primordials;
const { fromCharCode } = String;
const decodeBase64 = globalThis.atob;

export type DataFormat = 'module' | 'json' | 'wasm';
const KINDS: Record<DataFormat, ModuleKind> = { module: 'esm', json: 'json', wasm: 'wasm' };

export const isDataUrl = (specifier: string): boolean => exec(/^[\0- ]*data:/i, specifier) !== null;

export const dataUrlHref = (specifier: string): string => new URLConstructor(specifier).href;

/** The bytes and the format of `url`; a type no loader reads is refused by {@link dataUrlModule}. */
export function readDataUrl(url: string): {
  bytes: Uint8Array<ArrayBuffer>;
  format: DataFormat | undefined;
  mime: string | null;
} {
  const parts = exec(/^data:([^,#]*),([^#]*)/, url);
  if (parts === null) throw new ERR_INVALID_URL(url);
  const [, head = '', data = ''] = parts;
  let bytes = percentDecoded(data);
  if (exec(/; *base64[\t\n\f\r ]*$/i, head)) {
    let text = '';
    for (const byte of bytes) text += fromCharCode(byte);
    try {
      text = decodeBase64(text);
    } catch {
      throw new ERR_INVALID_URL(url);
    }
    bytes = Uint8Array.from(text, (char) => char.charCodeAt(0));
  }
  const mime = exec(/^([^/]+\/[^;,]+)/, head)?.[1] ?? null;
  const type = mime?.trim().toLowerCase();
  const format =
    type === 'text/javascript' || type === 'application/javascript'
      ? 'module'
      : type === 'application/json'
        ? 'json'
        : type === 'application/wasm'
          ? 'wasm'
          : undefined;
  return { bytes, format, mime };
}

function percentDecoded(text: string): Uint8Array<ArrayBuffer> {
  const given = new TextEncoder().encode(text);
  const bytes = new Uint8Array(given.length);
  let length = 0;
  for (let at = 0; at < given.length; at += 1) {
    const hex =
      given[at] === 0x25 &&
      exec(/^[\da-f]{2}$/i, fromCharCode(given[at + 1] ?? 0, given[at + 2] ?? 0))?.[0];
    if (hex) at += 2;
    bytes[length++] = hex ? Number.parseInt(hex, 16) : (given[at] as number);
  }
  return bytes.slice(0, length);
}

/**
 * The module a `data:` specifier is. Undefined: the resolver's to find. A module of a `data:` URL has no
 * place: it names builtins and whole URLs.
 */
export function dataUrlImport(specifier: string, importer: string): ResolvedModule | undefined {
  if (isDataUrl(specifier)) {
    const url = dataUrlHref(specifier);
    const { bytes, format, mime } = readDataUrl(url);
    if (format === undefined) throw new ERR_UNKNOWN_MODULE_FORMAT(mime, url);
    const { raw, compiled } = moduleTexts(bytes);
    const kind = KINDS[format];
    return { id: url, url, kind, source: kind === 'esm' ? compiled : raw, packageRoot: null };
  }
  if (!isDataUrl(importer) || isBuiltinSpecifier(specifier) || URLConstructor.canParse(specifier))
    return undefined;
  throw new ERR_UNSUPPORTED_RESOLVE_REQUEST(specifier, importer);
}
