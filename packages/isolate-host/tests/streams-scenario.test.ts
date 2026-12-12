/**
 * node-streams goal carrier (docs/backlog/epics/node-streams-as-in-node/map.md item 0), isolate
 * host: each `c-*` program run by its own sandbox (`exec`) over the same files as live
 * `node <program>` on this runner, the oracle run per case too, so no case reads another's state.
 * Equal whole: exit code, stdout, stderr, the written files (unit 9-i). Browser-host twins:
 * owning unit replaces its pin with Node's. Browser-host twins: tests/browser-unit
 * `streams-scenario-*.spec.ts`, tests/no-coi `streams-scenario.spec.ts`.
 */
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inSandboxWritten } from './package-closure.ts';
import { CONSUMER_PINS } from './stream-consumer-pins.ts';
import { CONSUMERS, differingRows, maskCounts, nodePin } from './stream-consumers.ts';
import {
  CARRIER,
  type Program,
  entriesOf,
  inNode,
  isWritten,
  manifest,
  manifestOf,
  programFile,
  withoutRaceRows,
  workspace,
} from './streams-scenario.ts';
import { type Observed, pinOf } from './zlib-scenario.ts';

const here = dirname(fileURLToPath(import.meta.url));
async function inIsolate(p: Program): Promise<Observed> {
  const r = await inSandboxWritten(workspace(p), programFile(p), (path) => isWritten(p, path));
  return {
    exitCode: r.exitCode,
    stdout: r.stdout,
    stderr: r.stderr,
    output: await manifestOf(r.written),
  };
}

describe('node-streams goal scenario vs Node (isolate host)', () => {
  for (const p of CARRIER) {
    // Above the oracle's bound plus the sandbox's `exec` bound (120 s, `inSandboxWritten`).
    it(`${p.id} ${p.title}`, { timeout: 240_000 }, async () => {
      const node = pinOf(await inNode(p));
      const rifty = pinOf(await inIsolate(p));
      expect(rifty).toEqual(node);
    });
  }
});

describe('unit 8b consumer rows vs Node (isolate host)', () => {
  for (const p of CONSUMERS) {
    it(`${p.id} ${p.title}`, { timeout: 240_000 }, async () => {
      const node = maskCounts(pinOf(await inNode(p)));
      const rifty = pinOf(await inIsolate(p));
      expect(node, "Node's side").toEqual(nodePin(p.id, 'pipe'));
      const pin = CONSUMER_PINS.isolate[p.id];
      expect(rifty).toEqual(pin?.outcome ?? node);
      expect(differingRows(node, rifty), 'differing rows = the pin’s owned rows').toEqual(
        Object.keys(pin?.rows ?? {}).sort(),
      );
    });
  }
});

describe('b1-bindings write/close race (#786)', () => {
  const data = '3a6eb0790f39ac87c94f3856b2dd2c5d110e6811602261a9a923d3bb23adc8b7';
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const other = 'b.txt sha256 ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n';
  const write = 'write cb ok,close cb ok,"data"';
  const badFd = 'write cb EBADF:EBADF: bad file descriptor, write,close cb ok,""';
  const observed = (order: string, hash: string) => ({
    stdout: `fs.read callback vs a timer due now => timer,immediate,read cb
fs.write then fs.close in the same tick: bytes land => ${order}
`,
    output: `${other}w.txt sha256 ${hash}\n`,
  });

  it.each([
    [write, data],
    ['close cb ok,write cb ok,"data"', data],
    [badFd, empty],
    ['close cb ok,write cb EBADF:EBADF: bad file descriptor, write,""', empty],
  ])('compares the pinned guest to Node printing %s', (order, hash) => {
    const guest = observed(write, data);
    const live = withoutRaceRows('b1-bindings', observed(order, hash), true);
    expect(live).toEqual(withoutRaceRows('b1-bindings', guest));
    expect(live.output).toBe(`${other}w.txt <Node race>\n`);
    expect(guest).toEqual(observed(write, data));
  });

  it.each([
    [badFd, data],
    [write, empty],
  ])('rejects the opposite w.txt hash for %s', (order, hash) => {
    expect(() => withoutRaceRows('b1-bindings', observed(order, hash), true)).toThrow('w.txt');
  });

  it('rejects an unknown order even with the data hash', () => {
    const run = observed('write cb ok,"data",close cb ok', data);
    expect(() => withoutRaceRows('b1-bindings', run, true)).toThrow('fs.write then fs.close');
  });

  it('requires exactly one w.txt entry', () => {
    const run = observed(write, data);
    for (const output of [null, other, `${run.output}w.txt sha256 ${empty}\n`]) {
      expect(() => withoutRaceRows('b1-bindings', { ...run, output }, true)).toThrow('w.txt');
    }
  });
});

// External review of PR #467, round 3: a zip is compared by every container byte but `ZIP_MASKS`.
describe('a zip entry of the manifest sees every container byte', () => {
  const JSZip = createRequire(
    join(realpathSync(join(here, '../node_modules/exceljs')), 'package.json'),
  )('jszip') as new () => {
    file(name: string, data: string, options?: { date?: Date }): void;
    generateAsync(o: Record<string, unknown>): Promise<Uint8Array>;
  };
  const zip = async (
    names: readonly string[],
    options: Record<string, unknown> = {},
    core = '<x>2026-01-01T00:00:00.000Z</x>',
  ): Promise<Uint8Array> => {
    const z = new JSZip();
    for (const name of names)
      z.file(name, name === 'docProps/core.xml' ? core : `${name} body`, { date: new Date(0) });
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', ...options });
  };
  const NAMES = ['a.xml', 'docProps/core.xml', 'b.xml'];
  const of = async (b: Uint8Array): Promise<string | null> => manifest(await entriesOf('x.zip', b));
  const cat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    const o = new Uint8Array(a.length + b.length);
    o.set(a);
    o.set(b, a.length);
    return o;
  };
  it('changes with bytes before, after and around the structures', async () => {
    const base = await zip(NAMES);
    const four = new Uint8Array([1, 2, 3, 4]);
    for (const changed of [cat(base, four), cat(four, base)])
      expect(await of(changed)).not.toEqual(await of(base));
  });
  it('changes with a comment, the entry order, a data descriptor, external attributes', async () => {
    const base = await of(await zip(NAMES));
    expect(await of(await zip(NAMES, { comment: 'c' }))).not.toEqual(base);
    expect(await of(await zip([...NAMES].reverse()))).not.toEqual(base);
    expect(await of(await zip(NAMES, { streamFiles: true }))).not.toEqual(base);
    expect(await of(await zip(NAMES, { platform: 'UNIX' }))).not.toEqual(base);
  });
  it("hides docProps/core.xml's timestamps and what follows from them, nothing else", async () => {
    const base = await of(await zip(NAMES));
    expect(await of(await zip(NAMES, {}, '<x>1999-12-31T23:59:59.5Z</x>'))).toEqual(base);
    expect(await of(await zip(NAMES, {}, '<x>2026-01-01T00:00:00.000Z</x><y/>'))).not.toEqual(base);
  });
  it('names an empty archive', async () => {
    expect(await of(await zip([]))).toMatch(/^x\.zip!eocd .*entries=0 /);
  });
});
