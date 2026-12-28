/**
 * Host-realm `vm` script offsets (ADR-0450). A script with a non-zero
 * `lineOffset` / `columnOffset` is evaluated under a `sourceURL` identity that
 * carries its offsets and filename; the realm's `Error.prepareStackTrace`
 * owner (ADR-0581, `internal/error-stack-hook.ts`) then hands every stack hook
 * (guest or default) CallSites projected to Node's positions (`callsite-projection.ts`).
 */
import {
  installStackProjection,
  nextScriptId,
  projectGuestHook,
  setSourceColumn,
} from '../../internal/error-stack-hook.ts';
import { SCHEME, type SourceColumn, encodeFilename, sourceURLOf } from './callsite-projection.ts';
import { frozenErrorGap, ownSourceURL } from './own-source-url.ts';

const DEFAULT_FILENAME = 'evalmachine.<anonymous>';

/**
 * `sourceURL` to append to a host-realm script: its own when the code names
 * itself, the filename for zero offsets (V8 trims and cuts a name at whitespace: an identity
 * that reads back as it), else an offset identity — which installs the projection and carries
 * the script's own name. An identity-shaped name is wrapped too, so a guest
 * name is never read back as offsets. A context script always gets an identity, for its
 * `contextColumns`.
 */
export function hostScriptSourceURL(
  code: string,
  filename: string | undefined,
  lineOffset: number,
  columnOffset: number,
  contextColumns?: SourceColumn,
): string | undefined {
  const own = ownSourceURL(code);
  const plain = filename === undefined ? DEFAULT_FILENAME : String(filename);
  if (!contextColumns && lineOffset === 0 && columnOffset === 0 && !own?.startsWith(SCHEME)) {
    // Code that spells `sourceURL` may give `eval` this very name: V8 tells the two by it alone.
    const alone = own === undefined && !code.includes('sourceURL');
    if (alone && !plain.startsWith(SCHEME) && plain && sourceURLOf(plain) === plain) return plain;
    // Where no identity is read back (a frozen `Error`, a guest's accessor): V8's own reading of the
    // name, not a refusal.
    if (!projectGuestHook() && (own !== undefined || !plain.startsWith(SCHEME)))
      return own ?? (plain || undefined);
  }
  if (!installStackProjection()) {
    // Without the hook a context script's frames keep the name and lose the columns.
    if (contextColumns && lineOffset === 0 && columnOffset === 0) return own ? undefined : plain;
    throw frozenErrorGap('prepareStackTrace');
  }
  const ownPart = own === undefined ? '' : `/${encodeFilename(own)}`;
  const url = `${SCHEME}${lineOffset}/${columnOffset}/${encodeFilename(plain)}${ownPart}`;
  if (!contextColumns) return url;
  const script = `${url}#${nextScriptId()}`;
  setSourceColumn(script, contextColumns);
  return script;
}
