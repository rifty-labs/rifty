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
  const plain = filename === undefined ? undefined : String(filename);
  if (!contextColumns && lineOffset === 0 && columnOffset === 0) {
    if (own !== undefined && !own.startsWith(SCHEME)) return own;
    if (own === undefined) {
      if (!plain) return undefined;
      const named = sourceURLOf(plain);
      // A frozen `Error` reads no identity back: V8's cut of the name, not a refusal.
      if (!plain.startsWith(SCHEME))
        return named === plain || installStackProjection() ? named : plain;
    }
  }
  if (!installStackProjection()) {
    // Without the hook a context script's frames keep the name and lose the columns.
    if (contextColumns && lineOffset === 0 && columnOffset === 0) return own ? undefined : plain;
    throw frozenErrorGap('prepareStackTrace');
  }
  const ownPart = own === undefined ? '' : `/${encodeFilename(own)}`;
  const url = `${SCHEME}${lineOffset}/${columnOffset}/${encodeFilename(plain ?? DEFAULT_FILENAME)}${ownPart}`;
  if (!contextColumns) return url;
  const script = `${url}#${nextScriptId()}`;
  setSourceColumn(script, contextColumns);
  return script;
}
