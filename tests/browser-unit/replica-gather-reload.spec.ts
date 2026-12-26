/**
 * ADR-0643 acceptance on the persisted Workbench host (real OPFS replica, real Workers): the page
 * is reloaded without cooperative close at chosen moments — mid write burst once a guest fsync's
 * batch is on the disk (ADR-0682), mid write stream right after a flush acknowledgement (ops are gathering when it is
 * asked), after a flushed install, mid `npm ci` — and the reopened project holds what each barrier
 * promised, a prefix of the writes (never a later file without the earlier ones, never a torn
 * one), and a tree npm continues from.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { extractNpm, manifest } from './fixtures/npm-express/oracle.ts';
import { blockExternalRequests, setup } from './fixtures/npm-express/scenario.ts';
import { assets } from './fixtures/pnpm-express/assets.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const FILES = 4000;
const SYNCED = 400;
/** File `i` of the burst: its own length and fill, so a torn or misplaced file reads wrong. */
const burst = `const fs=require('node:fs');fs.mkdirSync('burst');let i=0;
const name=(n)=>'burst/f'+String(n).padStart(6,'0');
const write=()=>{fs.writeFileSync(name(i),Buffer.alloc(512+(i%997),i%251));i++;};
const tick=()=>{for(let k=0;k<4&&i<${FILES};k++)write();
if(i===${SYNCED}){const fd=fs.openSync('burst-synced','w');fs.writeSync(fd,['synced','after',String(i)].join(' '));fs.fsyncSync(fd);fs.closeSync(fd);console.log('SYNCED');}
if(i<${FILES})setTimeout(tick,1);else console.log('DONE');};tick();`;
/** Never ends: a write every 0.25 ms (4 per 1 ms tick), so ops are always gathering. */
const stream = `const fs=require('node:fs');fs.mkdirSync('stream');let i=0;
const name=(n)=>'stream/f'+String(n).padStart(6,'0');
setInterval(()=>{for(let k=0;k<4;k++){fs.writeFileSync(name(i),Buffer.alloc(512+(i%997),i%251));i++;}
if(i===200)console.log('STREAMING');},1);`;
const check = `const fs=require('node:fs');const d=process.argv[2];const names=fs.readdirSync(d).sort();let torn=0;
names.forEach((n,i)=>{const b=fs.readFileSync(d+'/'+n);if(n!=='f'+String(i).padStart(6,'0')||b.length!==512+(i%997)||b.some(x=>x!==i%251))torn++;});
console.log(JSON.stringify({count:names.length,torn}));`;
const inspect = `const fs=require('node:fs'),{createHash}=require('node:crypto'),{join}=require('node:path');const t=[];
const v=(p)=>{const s=fs.lstatSync(p);if(s.isDirectory()){t.push(p);for(const n of fs.readdirSync(p).sort())v(join(p,n));}else t.push(p+' '+createHash('sha256').update(fs.readFileSync(p)).digest('hex'));};
const d=process.argv[2];v(join(d,'node_modules'));t.push(createHash('sha256').update(fs.readFileSync(join(d,'package-lock.json'))).digest('hex'));console.log(JSON.stringify(t));`;

/** Whether some file of the origin's storage holds `text`: no question to the owner, so no flush. */
const onDisk = (page: Page, wanted: string) =>
  page.evaluate(async (wanted) => {
    const walk = async (dir: FileSystemDirectoryHandle): Promise<boolean> => {
      for await (const entry of dir.values()) {
        if (entry.kind === 'directory') {
          if (await walk(entry as FileSystemDirectoryHandle)) return true;
          continue;
        }
        const file = await (entry as FileSystemFileHandle).getFile().catch(() => null);
        if (file && (await file.text().catch(() => '')).includes(wanted)) return true;
      }
      return false;
    };
    return walk(await navigator.storage.getDirectory());
  }, wanted);

/** Starts `line` in a fresh terminal and resolves once its output shows `marker`; the run goes on. */
function startUntil(page: Page, line: string, marker: string): Promise<string> {
  return page.evaluate(
    async ({ fixtureUrl, line, marker }) => {
      const f = await import(/* @vite-ignore */ fixtureUrl);
      const terminal = f.currentProject().terminals.open();
      let out = '';
      return new Promise<string>((resolve, reject) => {
        terminal.attach((chunk: string) => {
          out += chunk;
          if (out.includes(marker)) resolve(out);
        });
        terminal
          .run(line)
          .exited.then(() => reject(new Error(`exited before ${marker}: ${out}`)), reject);
      });
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, line, marker },
  );
}

test('reloads mid burst, after flush and mid npm ci reopen to what each barrier promised', async ({
  page,
}) => {
  test.setTimeout(600_000);
  const dir = mkdtempSync(join(tmpdir(), 'replica-gather-'));
  const outdir = mkdtempSync(resolve('node_modules/replica-gather-workers-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    extractNpm(dir);
    mkdirSync(join(dir, 'app'));
    writeFileSync(join(dir, 'app/package.json'), manifest);
    const external = await blockExternalRequests(page);
    const input = await setup(page, dir);
    const options = {
      workspaceId: 'replica-gather',
      registryUrl: registry.registryUrl,
      workerAssets: await assets(outdir),
      registryOrigin: input.origin,
      template: 'hidden-empty',
      persistence: 'required',
      namespace: `replica-gather-${crypto.randomUUID()}`,
    } as const;
    // One shell across lines (its cwd persists): no line changes directory.
    const run = async (line: string) => {
      const r = await execLine(page, line);
      expect(r.exit, r.out).toBe(0);
      return r.out.trim();
    };
    const reopen = async () => {
      await page.reload();
      await gotoHarness(page);
      await bootOwner(page, options);
      expect(
        await page.evaluate(async (url) => {
          const f = await import(/* @vite-ignore */ url);
          const workbench = f.currentWorkbench();
          return {
            storage: workbench.snapshot().storage,
            issues: workbench.health.snapshot().issues,
          };
        }, sealedWorkbenchFixtureUrl),
      ).toEqual({
        storage: { policy: 'required', backend: 'opfs', durability: 'durable' },
        issues: [],
      });
    };
    await gotoHarness(page);
    await bootOwner(page, options);
    await page.evaluate(
      async ({ fixtureUrl, unpack, url, burst, stream, check, inspect }) => {
        const f = await import(/* @vite-ignore */ fixtureUrl);
        await f.writeProjectText('/scratch/unpack.cjs', unpack);
        await f.writeProjectText('/scratch/burst.cjs', burst);
        await f.writeProjectText('/scratch/stream.cjs', stream);
        await f.writeProjectText('/scratch/check.cjs', check);
        await f.writeProjectText('/scratch/tree.cjs', inspect);
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await f.currentProject().files.writeFile('/npm.bin', body, { expectedVersion: null });
      },
      {
        fixtureUrl: sealedWorkbenchFixtureUrl,
        unpack: input.unpack,
        url: input.url,
        burst,
        stream,
        check,
        inspect,
      },
    );
    await run('node unpack.cjs npm.bin /tmp/npm');
    await flushOwnerDurable(page);

    await test.step('mid burst, once a guest fsync’s batch is on the disk', async () => {
      await startUntil(page, 'node burst.cjs', 'SYNCED');
      // fsync answers at once (ADR-0682): what it covers goes in a spaced batch, seen on OPFS itself.
      await expect
        .poll(() => onDisk(page, `synced after ${SYNCED}`), { intervals: [20], timeout: 30_000 })
        .toBe(true);
      await reopen();
      const { count, torn } = JSON.parse(await run('node check.cjs burst'));
      // That batch: every write before the fsync. After it: a prefix, nothing torn.
      expect(torn).toBe(0);
      expect(count).toBeGreaterThanOrEqual(SYNCED);
      expect(count).toBeLessThanOrEqual(FILES);
    });

    await test.step('mid write stream, right after a flush acknowledgement', async () => {
      await startUntil(page, 'node stream.cjs', 'STREAMING');
      // Files the owner holds when the flush is asked: the last ~100 ms of them are still gathering.
      // A string: a TTY colours a logged number.
      const seen = Number(
        await run(`node -e "console.log(String(require('node:fs').readdirSync('stream').length))"`),
      );
      await page.evaluate(async (fixtureUrl) => {
        const f = await import(/* @vite-ignore */ fixtureUrl);
        await f.awaitProjectDurability();
      }, sealedWorkbenchFixtureUrl);
      await reopen();
      const { count, torn } = JSON.parse(await run('node check.cjs stream'));
      // flush: every write before it is on disk. After it: a prefix, nothing torn.
      expect(torn).toBe(0);
      expect(count).toBeGreaterThanOrEqual(seen);
    });

    const npm = 'node /tmp/npm/bin/npm-cli.js install express --prefix app';
    let installed: string[] = [];
    await test.step('after a flushed install: the same tree', async () => {
      await run(npm);
      installed = JSON.parse(await run('node tree.cjs app'));
      await flushOwnerDurable(page);
      await reopen();
      expect(JSON.parse(await run('node tree.cjs app'))).toEqual(installed);
    });

    await test.step('mid npm ci: the reopened tree is one npm continues from', async () => {
      // Real npm re-resolves a tree an interrupted `install` left half extracted; `ci` restarts from
      // the lock (both checked on Node 24.16 + npm 11.21.3, SIGKILL after a tarball).
      const ci = 'node /tmp/npm/bin/npm-cli.js ci --prefix app';
      await run('rm -r app/node_modules');
      await flushOwnerDurable(page);
      // A cold cache; the first tarball fetched: reify is extracting into node_modules.
      await startUntil(page, `${ci} --cache /tmp/cold-cache --loglevel http`, '.tgz');
      await reopen();
      await run(ci);
      expect(JSON.parse(await run('node tree.cjs app'))).toEqual(installed);
    });
    expect(external).toEqual([]);
  } finally {
    await closeOwner(page).catch(() => {});
    registry.close();
    process.umask(mask);
    rmSync(outdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
