import { type Page, expect, test } from '@playwright/test';
import { CONSUMER_PINS } from '../../packages/isolate-host/tests/stream-consumer-pins.ts';
import {
  differingRows,
  maskCounts,
  nodePin,
} from '../../packages/isolate-host/tests/stream-consumers.ts';
import {
  ARCHIVE,
  BROWSER_SKIPPED_ROWS,
  NODE_RACE_ROWS,
  type Program,
  WORKBENCH_SKIPPED,
  entriesOf,
  inNode,
  manifest,
  programFile,
  sha256Entry,
  skipArgs,
  verdict,
  withoutRaceRows,
  workspace,
} from '../../packages/isolate-host/tests/streams-scenario.ts';
import {
  type Observed,
  type Pin,
  browserMasks,
  pinOf,
} from '../../packages/isolate-host/tests/zlib-scenario.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { STEP_URL, UNPACK, serveSteps } from './fixtures/zlib-scenario.ts';

// The rows, one spec file per family (`streams-scenario-{carrier,matrices,consumers}.spec.ts`: the
// carrier `c-*`, the matrices `m*`/`w1`/`b1`, the consumers `g-*`); each declares its own tests (a
// shard selects a test by its declaring file). One file ran ~770 s on EPYC 7763 and set the
// browser-unit lane's floor.
// node-streams goal carrier (backlog epics/node-streams-as-in-node/map.md item 0), COI Workbench
// host (kernel child `node`, Chromium). Each case has its own page, owner and directory: the
// program's files unpacked by a guest `node` to `/tmp/s<id>` (the zlib carrier's helpers; out of
// the project tree, whose size a guest write's cost grows with), run by a rifty `node` runner that
// spawns `node <program>` with piped stdio, against live `node <program>` over the same files.
// Today's outcome pinned whole per program; the owning unit compares with Node.

/**
 * `node srun.cjs <dir> <program> [args]`: the child's stdio and exit code, then each written file (outside
 * `node_modules`, the program excepted) as `[path, file]` pairs: an archive's bytes (base64), any
 * other's sha256 by the guest's `crypto` (a 16 MiB file through the terminal costs more than the run).
 */
const RUNNER = `const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const [dir, program, ...args] = process.argv.slice(2);
const cwd = path.resolve(dir);
const child = spawn('node', [program, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '';
let stderr = '';
// Echoed as it comes, so a run stopped at its cap still shows the rows it printed.
child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; process.stdout.write(c); });
child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
child.on('close', (exitCode) => {
  const files = [];
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(cwd, rel)).sort()) {
      const p = rel === '' ? name : rel + '/' + name;
      if (p === 'node_modules' || p === program) continue;
      if (fs.statSync(path.join(cwd, p)).isDirectory()) walk(p);
      else {
        const b = fs.readFileSync(path.join(cwd, p));
        files.push([p, ${ARCHIVE}.test(p)
          ? { base64: b.toString('base64') }
          : { sha256: require('node:crypto').createHash('sha256').update(b).digest('hex') }]);
      }
    }
  };
  walk('');
  process.stdout.write('@@SS' + JSON.stringify({ stdout, stderr, exitCode, files }) + 'SS@@\\n');
});
`;

/** Today's outcome, measured on main d19d891b9: whole stderr under `browserMasks`. A guard has none. */
const PINS: Readonly<Record<string, Pin>> = {
  'm10-abort-order-leak': {
    exitCode: 0,
    stdout: `a guest abort listener added after pipeline sees the source destroyed => guest sees destroyed=true
listeners left on the signal after 10000 completed reduce({signal}) => threw TypeError
listeners left on the signal after 40000 completed finished(r, {signal}) => threw TypeError
`,
    stderr: '',
    output: null,
  },
  'b1-bindings': {
    exitCode: 0,
    stdout: `Buffer.isEncoding per name => utf8:true UTF8:true utf-8:true UTF-8:true Utf8:true ucs2:true UCS2:true ucs-2:true utf16le:true UTF16LE:true utf-16le:true latin1:true LATIN1:true binary:true BINARY:true base64:true BASE64:true base64url:true hex:true HEX:true ascii:true ASCII:true nope:false '':false
buf.toString(name) per name => utf8:41fd00fdfd UTF8:41fd00fdfd utf-8:41fd00fdfd UTF-8:41fd00fdfd Utf8:41fd00fdfd ucs2:4100 UCS2:4100 ucs-2:4100 utf16le:4100 UTF16LE:4100 utf-16le:4100 latin1:41e900ff80 LATIN1:41e900ff80 binary:41e900ff80 BINARY:41e900ff80 base64:51656b412f34413d BASE64:51656b412f34413d base64url:51656b415f3441 hex:34316539303066663830 HEX:34316539303066663830 ascii:4169007f00 ASCII:4169007f00 nope:threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: nope '':threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: 
Buffer.from(str, name) per name => utf8:41c3a9 UTF8:41c3a9 utf-8:41c3a9 UTF-8:41c3a9 Utf8:41c3a9 ucs2:4100e900 UCS2:4100e900 ucs-2:4100e900 utf16le:4100e900 UTF16LE:4100e900 utf-16le:4100e900 latin1:41e9 LATIN1:41e9 binary:41e9 BINARY:41e9 base64: BASE64: base64url: hex: HEX: ascii:41e9 ASCII:41e9 nope:threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: nope '':41c3a9
new StringDecoder(name).write+end per name => utf8:41fd00fdfd UTF8:41fd00fdfd utf-8:41fd00fdfd UTF-8:41fd00fdfd Utf8:41fd00fdfd ucs2:4100 UCS2:4100 ucs-2:4100 utf16le:4100 UTF16LE:4100 utf-16le:4100 latin1:41e900ff80 LATIN1:41e900ff80 binary:41e900ff80 BINARY:41e900ff80 base64:51656b412f34413d BASE64:51656b412f34413d base64url:51656b415f3441 hex:34316539303066663830 HEX:34316539303066663830 ascii:4169007f00 ASCII:4169007f00 nope:threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: nope '':41fd00fdfd
events.addAbortListener => typeof=function,aborted,disposable=function
fs.writev / fs.fsync / fs.writevSync / fs.fsyncSync types => writev:function fsync:function writevSync:function fsyncSync:function fdatasync:function
fs.read callback vs a timer due now => timer,immediate,read cb
fs.write then fs.close in the same tick: bytes land => write cb ok,close cb ok,"data"
`,
    stderr: '',
    output: `b.txt sha256 ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
w.txt sha256 3a6eb0790f39ac87c94f3856b2dd2c5d110e6811602261a9a923d3bb23adc8b7
`,
  },
};

/** A run's cap, below the test's: a run past it fails naming the last row it printed. */
const RUN_CAP_MS = 120_000;

const root = process.cwd().replaceAll('\\', '/');

/** The program's run in a fresh Workbench on `page`, its written files read back by the runner. */
async function inWorkbench(page: Page, p: Program, args: readonly string[]): Promise<Observed> {
  await serveSteps(page, () => new Map([[p.id, { files: workspace(p) }]]));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `bu-streams-${p.id}`,
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await page.evaluate(
      async ({ fixtureUrl, text, url }) => {
        const fixture = await import(/* @vite-ignore */ fixtureUrl);
        await fixture.writeProjectText('/scratch/srun.cjs', text.runner);
        await fixture.writeProjectText('/scratch/zunpack.cjs', text.unpack);
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await fixture.currentProject().files.writeFile('/s.bin', body, { expectedVersion: null });
      },
      {
        fixtureUrl: sealedWorkbenchFixtureUrl,
        text: { runner: RUNNER, unpack: UNPACK },
        url: `${STEP_URL}${p.id}`,
      },
    );
    const dir = `/tmp/s${p.id}`;
    const unpack = await execLine(page, `node zunpack.cjs s.bin ${dir}`);
    expect(unpack.exit, unpack.out).toBe(0);
    const line = [`node srun.cjs ${dir} ${programFile(p)}`, ...args].join(' ');
    const run = await page.evaluate(
      async ({ fixtureUrl, line, cap }) => {
        const fixture = await import(/* @vite-ignore */ fixtureUrl);
        const terminal = fixture.currentProject().terminals.open();
        let out = '';
        const detach = terminal.attach((c: string) => {
          out += c;
        });
        try {
          const r = terminal.run(line);
          const first = await Promise.race([
            r.exited,
            new Promise((res) => setTimeout(() => res('cap'), cap)),
          ]);
          if (first === 'cap') await r.stop();
          await r.close();
          return { capped: first === 'cap', out };
        } finally {
          detach();
        }
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, line, cap: RUN_CAP_MS },
    );
    if (run.capped) {
      const rows = run.out.split(/\r?\n/).filter((l) => l.includes(' => ') && !l.includes('@@SS'));
      throw new Error(
        `${p.id}: no exit within ${RUN_CAP_MS / 1000} s; last row printed: ${rows.at(-1) ?? '(none)'}; the row after it did not finish`,
      );
    }
    const json = /@@SS(.*)SS@@/su.exec(run.out)?.[1];
    if (json === undefined) throw new Error(`runner printed no result\n${run.out}`);
    const r = JSON.parse(json) as {
      stdout: string;
      stderr: string;
      exitCode: number | null;
      files: [string, { base64: string } | { sha256: string }][];
    };
    const entries = await Promise.all(
      r.files.map(([path, f]) =>
        'sha256' in f
          ? [[path, sha256Entry(f.sha256)] as [string, string]]
          : entriesOf(path, Buffer.from(f.base64, 'base64')),
      ),
    );
    return {
      exitCode: r.exitCode,
      stdout: r.stdout,
      stderr: r.stderr,
      output: manifest(entries.flat()),
    };
  } finally {
    await closeOwner(page);
  }
}

export const GOAL_ROWS = 'node-streams goal scenario vs Node (COI Workbench)';
export const CONSUMER_ROWS = 'unit 8b consumer rows vs Node (COI Workbench)';

/** A carrier or matrix program's row title. */
export function goalTitle(p: Program): string {
  const skipped = WORKBENCH_SKIPPED[p.id];
  const rows = BROWSER_SKIPPED_ROWS[p.id] ?? [];
  const title = [verdict(p), ...rows.map((r) => `row «${r.row}» skipped ${r.why}`)].join('; ');
  return `${p.id} ${p.title} — ${skipped ?? title}`;
}

/** A carrier or matrix program's row: Workbench against live Node, or its pin. */
export function goalRow(p: Program) {
  return async ({ page }: { page: Page }) => {
    const skipped = WORKBENCH_SKIPPED[p.id];
    const rows = BROWSER_SKIPPED_ROWS[p.id] ?? [];
    test.skip(skipped !== undefined, skipped);
    test.setTimeout(300_000);
    const args = skipArgs(rows);
    const node = pinOf(await inNode(p, args));
    const rifty = pinOf(await inWorkbench(page, p, args), browserMasks(root));
    const pin = PINS[p.id];
    // A pin when an owner is named, or when Node races a row (the pin keeps the guest's line of it).
    const races = p.id in NODE_RACE_ROWS;
    expect(pin === undefined, 'a pin exactly when an owner is named or Node races a row').toBe(
      p.owners.length === 0 && !races,
    );
    if (pin === undefined) return expect(rifty).toEqual(node);
    expect(rifty).toEqual(pin);
    const mine = withoutRaceRows(p.id, rifty);
    const live = withoutRaceRows(p.id, node, true);
    // No owner left: a guard, equal to live Node but its race rows.
    if (p.owners.length === 0) return expect(mine, 'a guard: Node-race rows dropped').toEqual(live);
    expect(mine, 'the pin is a gap against live Node (Node-race rows dropped)').not.toEqual(live);
  };
}

/** A unit 8b consumer program's row. */
export function consumerRow(p: Program) {
  return async ({ page }: { page: Page }) => {
    test.setTimeout(300_000);
    // The runner spawns the program with stdin `ignore`: so does the oracle.
    const node = maskCounts(pinOf(await inNode(p, [], 'ignore')));
    const rifty = pinOf(await inWorkbench(page, p, []), browserMasks(root));
    expect(node, "Node's side").toEqual(nodePin(p.id, 'ignore'));
    const pin = CONSUMER_PINS.workbench[p.id];
    expect(rifty).toEqual(pin?.outcome ?? node);
    expect(differingRows(node, rifty), 'differing keys = the pin’s owned keys').toEqual(
      Object.keys(pin?.rows ?? {}).sort(),
    );
  };
}
