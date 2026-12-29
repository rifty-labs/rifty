/**
 * Inputs of Node v24.16.0's generated `querystring` (ADR-0574): io's `primordials`, Node's error class, `buffer`; and
 * ada's `toASCII`, for `lib/url.js` too (`node-members/legacy-url.ts`).
 */
import { primordials } from '@riftydev/io';
import { nodeError } from '../../internal/node-validators.ts';
import { URLConstructor } from '../../internal/posix-file-url.ts';
import bufferModule from '../buffer.ts';
import createQuerystring from './generated/querystring.js';
import { createToASCII, nativeHostOf } from './to-ascii.ts';

const ERR_INVALID_URI = nodeError(URIError, 'ERR_INVALID_URI', () => 'URI malformed');
/** The `URL` captured when the runtime loaded; `undefined` in the isolate guest. */
const NativeURL = URLConstructor as typeof URL | undefined;
const hostnameOf =
  NativeURL &&
  (Reflect.getOwnPropertyDescriptor(NativeURL.prototype, 'hostname')?.get as (this: URL) => string);

export const toASCII = createToASCII(nativeHostOf(NativeURL, hostnameOf));

const MODULES: Readonly<Record<string, unknown>> = {
  buffer: bufferModule,
  'internal/errors': { codes: { ERR_INVALID_URI } },
};
export const querystring = createQuerystring(primordials, (id) => MODULES[id]);
