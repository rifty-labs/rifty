import { describe, expect, it } from 'vitest';
import { DEP_SNAPSHOT_TAR_BLOCK as BLOCK, readDepSnapshotTar } from './internal/index.ts';

const enc = new TextEncoder();

/** One ustar header (`type` '0' file, '2' link, '5' directory, 'x' PAX), its checksum filled in. */
function header(path: string, type: string, size: number, mode = 0o644, linkname = ''): Uint8Array {
  const h = new Uint8Array(BLOCK);
  const octal = (at: number, width: number, value: number): void =>
    h.set(enc.encode(value.toString(8).padStart(width - 1, '0')), at);
  h.set(enc.encode(path), 0);
  octal(100, 8, mode);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, 0);
  h[156] = type.charCodeAt(0);
  h.set(enc.encode(linkname), 157);
  h.set(enc.encode('ustar\0' + '00'), 257);
  h.fill(32, 148, 156);
  const sum = h.reduce((a, b) => a + b, 0);
  h.set(enc.encode(`${sum.toString(8).padStart(6, '0')}\0 `), 148);
  return h;
}

const record = (key: string, value: string): string => {
  const body = ` ${key}=${value}\n`;
  const bytes = enc.encode(body).length;
  let n = bytes + 1;
  while (String(n).length + bytes !== n) n = String(n).length + bytes;
  return `${n}${body}`;
};

interface Extra {
  readonly path: string;
  readonly type: string;
  readonly mode?: number;
  readonly linkname?: string;
  readonly pax?: Record<string, string>;
}

/** A minimal envelope; `pax` records go before `payload/node_modules/a.js`; `extra` entries last. */
function envelope(pax: Record<string, string>, extra: readonly Extra[] = []): Uint8Array {
  const blocks: Uint8Array[] = [];
  const add = (
    path: string,
    type: string,
    data = new Uint8Array(),
    mode?: number,
    link = '',
  ): void => {
    blocks.push(
      header(path, type, data.length, mode ?? (type === '5' ? 0o755 : 0o644), link),
      data,
    );
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) blocks.push(new Uint8Array(pad));
  };
  for (const dir of ['payload/', 'payload/node_modules/', 'rifty/']) add(dir, '5');
  add('payload/package.json', '0', enc.encode('{}'));
  add('payload/package-lock.json', '0', enc.encode('{}'));
  add('rifty/manifest.json', '0', enc.encode('{}'));
  const records = Object.entries(pax)
    .map(([k, v]) => record(k, v))
    .join('');
  add('PaxHeaders/a', 'x', enc.encode(records));
  add('payload/node_modules/a.js', '0', enc.encode('1'));
  for (const e of extra) {
    if (e.pax)
      add(
        'PaxHeaders/e',
        'x',
        enc.encode(
          Object.entries(e.pax)
            .map(([k, v]) => record(k, v))
            .join(''),
        ),
      );
    add(e.path, e.type, new Uint8Array(), e.mode, e.linkname);
  }
  blocks.push(new Uint8Array(BLOCK * 2));
  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of blocks) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

/** Edits the header named `name` in place, then fills its checksum in again unless `keepSum`. */
function patchHeader(
  tar: Uint8Array,
  name: string,
  edit: (h: Uint8Array) => void,
  keepSum = false,
): Uint8Array {
  const key = enc.encode(`${name}\0`);
  for (let at = 0; at + BLOCK <= tar.length; at += BLOCK) {
    const h = tar.subarray(at, at + BLOCK);
    if (!key.every((byte, index) => h[index] === byte)) continue;
    edit(h);
    if (!keepSum) {
      h.fill(32, 148, 156);
      const sum = h.reduce((a, b) => a + b, 0);
      h.set(enc.encode(`${sum.toString(8).padStart(6, '0')}\0 `), 148);
    }
    return tar;
  }
  throw new Error(`no header ${name}`);
}

const A = 'payload/node_modules/a.js';
const field = (h: Uint8Array, at: number, width: number, bytes: readonly number[]): void => {
  h.fill(0, at, at + width);
  h.set(bytes, at);
};
const ascii = (text: string): number[] => [...enc.encode(text)];

describe('dependency snapshot envelope reader', () => {
  it('reads every entry of an envelope: path, kind, bytes, mode, time', () => {
    const file = (path: string, text: string) => ({
      path,
      directory: false,
      bytes: enc.encode(text),
      mode: 0o644,
      mtimeMs: 0,
    });
    const dir = (path: string) => ({
      path,
      directory: true,
      bytes: new Uint8Array(),
      mode: 0o755,
      mtimeMs: 0,
    });
    expect(readDepSnapshotTar(envelope({}))).toEqual([
      dir('payload'),
      dir('payload/node_modules'),
      dir('rifty'),
      file('payload/package.json', '{}'),
      file('payload/package-lock.json', '{}'),
      file('rifty/manifest.json', '{}'),
      file(A, '1'),
    ]);
  });

  it('reads a non-ASCII name: raw UTF-8 in the header, or a PAX path', () => {
    const raw = patchHeader(envelope({}), A, (h) =>
      field(h, 0, 100, [...enc.encode('payload/node_modules/é-ü/日本.js')]),
    );
    expect(readDepSnapshotTar(raw).at(-1)?.path).toBe('payload/node_modules/é-ü/日本.js');
    const pax = envelope({ path: 'payload/node_modules/ünï.js' });
    expect(readDepSnapshotTar(pax).at(-1)?.path).toBe('payload/node_modules/ünï.js');
  });

  it('refuses a header name that is not UTF-8, as the decoder does', () => {
    const tar = patchHeader(envelope({}), A, (h) =>
      field(h, 0, 100, [...ascii('payload/node_modules/'), 0xff, 0x2e, 0x6a, 0x73]),
    );
    expect(() => readDepSnapshotTar(tar)).toThrow(TypeError);
  });

  it('reads a long name from its PAX path and a ustar prefix/name split', () => {
    const long = `payload/node_modules/${'d/'.repeat(70)}a.js`;
    expect(readDepSnapshotTar(envelope({ path: long })).at(-1)?.path).toBe(long);
    const split = patchHeader(envelope({}), A, (h) => {
      field(h, 0, 100, ascii('a.js'));
      field(h, 345, 155, ascii('payload/node_modules'));
    });
    expect(readDepSnapshotTar(split).at(-1)?.path).toBe(A);
  });

  it('refuses a header whose checksum does not match', () => {
    const tar = patchHeader(envelope({}), A, (h) => h.set(ascii('q')), true);
    expect(() => readDepSnapshotTar(tar)).toThrow(/header checksum mismatch/);
  });

  it('reads an octal field padded with spaces and NULs on either side', () => {
    const tar = patchHeader(envelope({}), A, (h) => field(h, 100, 8, ascii(' 0755 ')));
    expect(readDepSnapshotTar(tar).at(-1)?.mode).toBe(0o755);
  });

  it('refuses a numeric field that is not octal', () => {
    for (const [at, width, bytes] of [
      [100, 8, ascii('0000648')], // mode: 8 is no octal digit
      [124, 12, ascii('0000000 001')], // size: digits after padding
      [136, 12, ascii('           ')], // mtime: no digit
      [108, 8, ascii('-000001')], // uid: a sign
      [116, 8, [0xd0, 0xb0]], // gid: UTF-8, not ASCII
    ] as const) {
      const tar = patchHeader(envelope({}), A, (h) => field(h, at, width, bytes));
      expect(() => readDepSnapshotTar(tar), `field ${at}`).toThrow(/invalid octal header field/);
    }
    const checksum = patchHeader(envelope({}), A, (h) => field(h, 148, 8, ascii('9')), true);
    expect(() => readDepSnapshotTar(checksum)).toThrow(/invalid octal header field/);
    const notUtf8 = patchHeader(envelope({}), A, (h) => field(h, 100, 8, [0x30, 0xff]));
    expect(() => readDepSnapshotTar(notUtf8)).toThrow(TypeError);
  });

  it('refuses bytes after the NUL that ends a text field', () => {
    const tar = patchHeader(envelope({}), A, (h) => h.set([0x78], 99));
    expect(() => readDepSnapshotTar(tar)).toThrow(/invalid header text/);
  });

  it('reads an entry time: the header seconds, or the PAX mtime', () => {
    const a = (tar: Uint8Array) =>
      readDepSnapshotTar(tar).find((e) => e.path === 'payload/node_modules/a.js');
    expect(a(envelope({}))?.mtimeMs).toBe(0);
    expect(a(envelope({ mtime: '1700000000.5' }))?.mtimeMs).toBe(1_700_000_000_500);
  });

  it('admits a signed PAX mtime (a file before 1970), as the reader always did', () => {
    const entry = readDepSnapshotTar(envelope({ mtime: '-1' })).find(
      (e) => e.path === 'payload/node_modules/a.js',
    );
    expect(entry?.mtimeMs).toBe(-1000);
  });

  // Old writers (workbench `headerFor`) put 0o644/0o755 in every header: read back as those defaults.
  it("carries each entry's permission bits from the header mode field", () => {
    const entries = readDepSnapshotTar(
      envelope({}, [
        { path: 'payload/node_modules/.bin', type: '5', mode: 0o700 },
        { path: 'payload/node_modules/.bin/x', type: '0', mode: 0o755 },
      ]),
    );
    const mode = (path: string) => entries.find((e) => e.path === path)?.mode;
    expect(mode('payload/node_modules/a.js')).toBe(0o644);
    expect(mode('payload')).toBe(0o755);
    expect(mode('payload/node_modules/.bin')).toBe(0o700);
    expect(mode('payload/node_modules/.bin/x')).toBe(0o755);
  });

  it('carries a symbolic link (typeflag 2): its target verbatim, no bytes', () => {
    const long = `../${'x/'.repeat(60)}cli.js`;
    const entries = readDepSnapshotTar(
      envelope({}, [
        { path: 'payload/node_modules/.bin', type: '5' },
        { path: 'payload/node_modules/.bin/x', type: '2', mode: 0o777, linkname: '../x/cli.js' },
        { path: 'payload/node_modules/.bin/y', type: '2', mode: 0o777, pax: { linkpath: long } },
      ]),
    );
    const x = entries.find((e) => e.path === 'payload/node_modules/.bin/x');
    expect(x).toMatchObject({ directory: false, link: '../x/cli.js', bytes: new Uint8Array() });
    expect(entries.find((e) => e.path === 'payload/node_modules/.bin/y')?.link).toBe(long);
    expect(entries.find((e) => e.path === 'payload/node_modules/a.js')?.link).toBeUndefined();
  });

  it('refuses a link outside node_modules, and an entry beneath a link', () => {
    expect(() =>
      readDepSnapshotTar(envelope({}, [{ path: 'rifty/l', type: '2', linkname: 'manifest.json' }])),
    ).toThrow(/unsupported envelope entry "rifty\/l"/);
    expect(() =>
      readDepSnapshotTar(
        envelope({}, [
          { path: 'payload/node_modules/l', type: '2', linkname: 'a.js' },
          { path: 'payload/node_modules/l/f', type: '0' },
        ]),
      ),
    ).toThrow(/file ancestor of "payload\/node_modules\/l\/f"/);
  });
});
