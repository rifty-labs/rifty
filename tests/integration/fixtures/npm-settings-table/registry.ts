/** The two packages, as every registry of the table has them. */
import { createHash } from 'node:crypto';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';

const NAMES = ['@acme/scoped', 'plain', 'scripted', 'peered'];
const FIELDS: Readonly<Record<string, object>> = {
  // Its install script leaves `ran` in the project.
  scripted: { scripts: { postinstall: 'echo ran > "$INIT_CWD/ran"' } },
  // There is no such `plain`.
  peered: { peerDependencies: { plain: '2.0.0' } },
};
/** `optional`: the project can do without the scoped one. */
export function requests(optional = false) {
  const [scoped, plain] = NAMES.map((name) => ({ [name]: '1.0.0' }));
  return optional
    ? { dependencies: plain, optionalDependencies: scoped }
    : { dependencies: { ...scoped, ...plain } };
}
/** What else the project has: a script somewhere, `plain` for development alone, or a package at odds with it. */
export type With =
  | 'a script'
  | 'an optional script'
  | 'a script of its own'
  | 'a directory with a script'
  | 'development'
  | 'a peer conflict';
export function manifestOf({
  optional,
  with: more,
}: { readonly optional?: boolean; readonly with?: With }) {
  const { dependencies, ...rest } = requests(optional) as { dependencies: Record<string, string> };
  const fields: Record<string, object> = { dependencies, ...rest };
  if (more === 'a script') fields.dependencies = { ...dependencies, scripted: '1.0.0' };
  if (more === 'a directory with a script')
    fields.dependencies = { ...dependencies, dir: 'file:dir' };
  if (more === 'a peer conflict') fields.dependencies = { ...dependencies, peered: '1.0.0' };
  if (more === 'an optional script') fields.optionalDependencies = { scripted: '1.0.0' };
  if (more === 'a script of its own') fields.scripts = { postinstall: 'echo ran > ran' };
  if (more === 'development') {
    const { plain, ...others } = dependencies;
    fields.dependencies = others;
    fields.devDependencies = { plain: plain! };
  }
  return `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields })}\n`;
}

const tarballs = new Map<string, Uint8Array>();
for (const name of NAMES) {
  const manifest = { name, version: '1.0.0', ...FIELDS[name] };
  const body = new TextEncoder().encode(JSON.stringify(manifest));
  const header = buildHeader('package/package.json', body.length);
  tarballs.set(name, await gzip(concat(header, padToBlock(body), TAR_TRAILER)));
}

/** `address` as it was asked for; null: there is none. */
export function answer(address: string): Uint8Array | string | null {
  const url = new URL(address);
  const path = decodeURIComponent(url.pathname);
  const name = NAMES.find((one) => path.endsWith(`/${one}`) || path.includes(`/${one}/-/`));
  if (name === undefined) return null;
  const bytes = tarballs.get(name)!;
  if (path.endsWith('.tgz')) return bytes;
  const file = `${name}/-/${name.split('/').at(-1)}-1.0.0.tgz`;
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  const dist = { tarball: `${url.origin}${path.slice(0, -name.length)}${file}`, integrity };
  const versions = { '1.0.0': { name, version: '1.0.0', ...FIELDS[name], dist } };
  return JSON.stringify({ name, 'dist-tags': { latest: '1.0.0' }, versions });
}

/** What one run did: each request with its key, npm's warnings, its error, the addresses in the lock. */
export interface Reading {
  readonly asked: readonly string[];
  readonly said: readonly string[];
  readonly lock: readonly string[];
  /** npm's code; of rifty, its words. */
  readonly error?: string;
  /** Of a row `with` more: the packages in node_modules, and `ran` where a script ran. */
  readonly left?: readonly string[];
}

/** `names`: what is in node_modules; `ran`: whether the project has the file a script leaves. */
export const leftOf = (names: readonly string[], ran: boolean): readonly string[] => [
  ...names.filter((name) => !name.startsWith('.')).sort(),
  ...(ran ? ['ran'] : []),
];

export function reading(
  asked: readonly string[],
  output: string,
  lock: string | null,
  error: string | undefined,
  left?: readonly string[],
): Reading {
  const packages = Object.values(JSON.parse(lock ?? '{}').packages ?? {}) as {
    resolved?: string;
  }[];
  return {
    asked: [...new Set(asked)].sort(),
    said: output.split('\n').filter((line) => line.startsWith('npm warn')),
    lock: packages.flatMap(({ resolved }) => resolved ?? []),
    ...(error !== undefined && { error }),
    ...(left !== undefined && { left }),
  };
}
