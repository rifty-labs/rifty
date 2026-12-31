# Probes of #2207: a refused twin batch written again, 2026-12-31

Node v24, vitest 3.2.7, the real `OpfsFsSync` over the real replica store; only the native files are supplied
(`native-replica.test-fixture.ts`), a write over `room` is refused. To run one: save it beside `twin-save.ts` as
`<name>.probe.test.ts`, with `main-twin.ts` = `twin-save.ts` of `03edf5bf6d` (and `r1-twin.ts` = of `fa5ab85c11`),
on the head named.

## Round 1, halves (`fa5ab85c11`); round 2, smallest first, removals last (`cd53e1d021` = HEAD)

```
[rotate: mv log log.1; new log] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/log=2097152 B, /app/log.1=MISSING ENOENT
[rotate: mv log log.1; new log] r1: before=[] said=no room refused threw=no batches=4
   after reload: /app/log="new", /app/log.1=MISSING ENOENT
[rotate: mv log log.1; new log] HEAD: before=[] said=no room refused threw=no batches=5
   after reload: /app/log="new", /app/log.1=MISSING ENOENT
[copytruncate] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/log=2097152 B, /app/log.1=MISSING ENOENT
[copytruncate] r1: before=[] said=no room refused threw=no batches=4
   after reload: /app/log="", /app/log.1=MISSING ENOENT
[copytruncate] HEAD: before=[] said=no room refused threw=no batches=5
   after reload: /app/log="", /app/log.1=MISSING ENOENT
[mv dir dir.bak; ln -s] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/d=dir, /app/d/big=2097152 B, /app/d.bak/big=MISSING ENOENT
[mv dir dir.bak; ln -s] r1: before=[] said=no room refused threw=no batches=6
   after reload: /app/d=link->o, /app/d/big=MISSING ELINK, /app/d.bak/big=MISSING ENOENT
[mv dir dir.bak; ln -s] HEAD: before=[] said=no room refused threw=no batches=5
   after reload: /app/d=link->o, /app/d/big=MISSING ELINK, /app/d.bak/big=MISSING ENOENT
[rm -r dir; ln -s (ELINK)] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/data="new", /app/d=link->o
[rm -r dir; ln -s (ELINK)] r1: before=[] said=no room refused threw=no batches=2
   after reload: /app/data="new", /app/d=link->o
[rm -r dir; ln -s (ELINK)] HEAD: before=[] said=no room refused threw=VfsError: ELINK: /app/d is a symbolic link to follow batches=1
   after reload: /app/data="old", /app/d=MISSING ENOENT
[empty dir and removal beside big] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/logs=MISSING ENOENT, /app/secret="s", /app/big=MISSING ENOENT
[empty dir and removal beside big] r1: before=[] said=no room refused threw=no batches=4
   after reload: /app/logs=dir, /app/secret=MISSING ENOENT, /app/big=MISSING ENOENT
[empty dir and removal beside big] HEAD: before=[] said=no room refused threw=no batches=4
   after reload: /app/logs=MISSING ENOENT, /app/secret="s", /app/big=MISSING ENOENT
[file -> dir beside big] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/a="file", /app/a/x=MISSING ENOTDIR, /app/data="old", /app/big=MISSING ENOENT
[file -> dir beside big] r1: before=[] said=no room refused threw=no batches=6
   after reload: /app/a=dir, /app/a/x="x", /app/data="new data", /app/big=MISSING ENOENT
[file -> dir beside big] HEAD: before=[] said=no room refused threw=no batches=5
   after reload: /app/a="file", /app/a/x=MISSING ENOTDIR, /app/data="old", /app/big=MISSING ENOENT
[link -> dir beside big] main: before=[] said=no room refused threw=no batches=2
   after reload: /app/a=link->o, /app/a/x=MISSING ELINK, /app/data="old", /app/big=MISSING ENOENT
[link -> dir beside big] r1: before=[] said=no room refused threw=no batches=6
   after reload: /app/a=dir, /app/a/x="x", /app/data="new data", /app/big=MISSING ENOENT
[link -> dir beside big] HEAD: before=[] said=no room refused threw=no batches=5
   after reload: /app/a=link->o, /app/a/x=MISSING ELINK, /app/data="old", /app/big=MISSING ENOENT
LOOP HEAD: ended=false ms=12189 batches=640 unsaved=/old /new /new/a /new/b /new/c
LOOP main: ended=true ms=3 batches=2 unsaved=/old /new /new/a /new/b /new/c
LOOP r1: ended=true ms=10 batches=8 unsaved=/new
```

## Round 3, whole groups of batches that share a path (`25072c90b8` = HEAD)

```
P1 rotated before the package, main: /log=524288 /log.1=ENOENT
P1 rotated before the package, HEAD: /log=3 /log.1=ENOENT
P1 the same with no twin at all: /log=3 /log.1=ENOENT
P2 written under a moved directory, main: /d/big=524288 /d.bak/big=ENOENT
P2 written under a moved directory, HEAD: /d/big=524288 /d.bak/big=ENOENT
P3 closed while written again on a silent disk, main: 1502 ms, report time 1500
P3 closed while written again on a silent disk, HEAD: 1501 ms, report time 1500
P4 a program that keeps writing, main: ended=true ms=50 batches=2
P4 a program that keeps writing, HEAD: ended=true ms=1356 batches=65
P2 exact, three batches, main: /d/big=524288 /d.bak2/big=ENOENT
P2 exact, three batches, HEAD: /d/big=3 /d.bak2/big=ENOENT
P5 copied with the package, removed by the next refused batch, main: /a=524288 /b=ENOENT
P5 copied with the package, removed by the next refused batch, HEAD: /a=ENOENT /b=ENOENT
P6 mkdir -p in both batches, main: small=ENOENT
P6 mkdir -p in both batches, HEAD: small=ENOENT
```

## Round 4, the batch of `main`, then a second for paths refused before it (`b3611e9f38` = HEAD)

"no twin": the same calls on the store alone. In "three" they are made in one turn, so that line compares nothing.

```
R4 one moved dir, made again | main: /d/big=524288 /d.old/big=ENOENT /d/x=1
R4 one moved dir, made again | HEAD: /d/big=ENOENT /d.old/big=ENOENT /d/x=1
R4 one moved dir, made again | no twin: /d/big=524288 /d.old/big=ENOENT /d/x=1
R4 two big rewrite refused, then rotated | main: /log=524288 /log.1=ENOENT
R4 two big rewrite refused, then rotated | HEAD: /log=3 /log.1=ENOENT
R4 two big rewrite refused, then rotated | no twin: /log=524288 /log.1=ENOENT
R4 three write during the first retry | main: /data=3 /edit=4
R4 three write during the first retry | HEAD: /data=3 /edit=ENOENT
R4 three write during the first retry | no twin: /data=ENOENT /edit=ENOENT
```

## Source: round 3

```ts
import { it, vi, afterEach } from 'vitest';
import { installOpfsFs } from '../../../vfs/src/opfs-storage.ts';
import { replicaRetry } from '../../../vfs/src/fs-sync.ts';
import { resetSyncMirror } from '../../../vfs/src/sync-mirror.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { twinSave as head } from './twin-save.ts';
import { twinSave as main } from './main-twin.ts';
afterEach(() => { resetSyncMirror(); vi.unstubAllGlobals(); });
const K = 1024, dir = '/.rifty-twins+x', s = (t: string) => new TextEncoder().encode(t), lots = (n = 512 * K) => new Uint8Array(n).fill(7);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function world(ms?: number) {
  const d: any = { room: Infinity, batches: [] as string[][], on: null };
  d.directory = nativeReplica(async (step: string, size: number) => {
    if (step !== 'segment.write') return;
    const paths = d.batches.at(-1);
    await d.on?.(paths);
    if (size > d.room) throw new DOMException('no room', 'QuotaExceededError');
  }, d.batches);
  const fs = (await installOpfsFs(d.directory, { layout: 'replica', ...(ms ? { ioReportTimeoutMs: ms } : {}) })).fsSync as any;
  fs.mkdirSync(dir);
  return { d, fs };
}
const side = (make: any, fs: any) => make({ flush: () => fs.flush(), fence: () => fs.fence(), retryReplica: replicaRetry(fs) }, '/.rifty-twins+');
const size = (fs: any, p: string) => { try { return fs.readFileBytesSync(p).length; } catch (e: any) { return e.code; } };
async function reload(d: any, fs: any) { fs.closeAll(); resetSyncMirror(); await sleep(20); return (await installOpfsFs(d.directory, { layout: 'replica' })).fsSync as any; }
const cache = (fs: any) => fs.writeFileSync(dir + '/native', lots(3072 * K));
const reset = (fs: any) => { fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir); };
for (const [who, make] of [['main', main], ['HEAD', head]] as const) {
  it('one ' + who, async () => {
    const { d, fs } = await world(); fs.writeFileSync('/log', lots()); await fs.flush(); d.room = 256 * K;
    fs.renameSync('/log', '/log.1'); await fs.flush();
    const t = side(make, fs), w = new AbortController().signal; await t.flush(dir, w);
    cache(fs); fs.writeFileSync('/log', s('new')); await t.flush(dir, w); reset(fs); await t.refused(dir);
    const l = await reload(d, fs); console.log('P1 rotated before the package, ' + who + ': /log=' + size(l, '/log') + ' /log.1=' + size(l, '/log.1')); l.closeAll();
  });
  it('one-plain ' + who, async () => {
    if (who === 'main') return;
    const { d, fs } = await world(); fs.writeFileSync('/log', lots()); await fs.flush(); d.room = 256 * K;
    fs.renameSync('/log', '/log.1'); await fs.flush(); fs.writeFileSync('/log', s('new')); await fs.flush();
    const l = await reload(d, fs); console.log('P1 the same with no twin at all: /log=' + size(l, '/log') + ' /log.1=' + size(l, '/log.1')); l.closeAll();
  });
  it('two ' + who, async () => {
    const { d, fs } = await world(); fs.mkdirSync('/d'); fs.writeFileSync('/d/big', lots()); await fs.flush(); d.room = 256 * K;
    const t = side(make, fs), w = new AbortController().signal; await t.flush(dir, w);
    cache(fs); fs.renameSync('/d', '/d.bak'); fs.mkdirSync('/d'); await fs.flush();
    d.on = (p: string[]) => { if (p.includes('/tmp_big')) { d.on = null; fs.rmSync('/tmp_big'); } };
    fs.writeFileSync('/d/big', s('new')); fs.writeFileSync('/tmp_big', lots()); await fs.flush();
    await t.flush(dir, w); reset(fs); await t.refused(dir);
    const l = await reload(d, fs); console.log('P2 written under a moved directory, ' + who + ': /d/big=' + size(l, '/d/big') + ' /d.bak/big=' + size(l, '/d.bak/big')); l.closeAll();
  });
  it('exact ' + who, async () => {
    const { d, fs } = await world(); fs.mkdirSync('/d'); fs.writeFileSync('/d/big', lots()); await fs.flush(); d.room = 256 * K;
    const t = side(make, fs), w = new AbortController().signal; await t.flush(dir, w);
    cache(fs); fs.renameSync('/d', '/d.bak'); fs.mkdirSync('/d'); await fs.flush();
    fs.writeFileSync('/d/big', s('new')); fs.writeFileSync('/tmp_big', lots()); await fs.flush();
    fs.renameSync('/d.bak', '/d.bak2'); await fs.flush();
    fs.rmSync('/tmp_big'); await fs.flush();
    await t.flush(dir, w); reset(fs); await t.refused(dir);
    const l = await reload(d, fs); console.log('P2 exact, three batches, ' + who + ': /d/big=' + size(l, '/d/big') + ' /d.bak2/big=' + size(l, '/d.bak2/big')); l.closeAll();
  });
  it('apart ' + who, async () => {
    const { d, fs } = await world(); fs.writeFileSync('/a', lots()); await fs.flush(); d.room = 256 * K;
    const t = side(make, fs), w = new AbortController().signal; await t.flush(dir, w);
    cache(fs); fs.writeFileSync('/b', lots()); await fs.flush();
    d.on = (p: string[]) => { if (p.includes('/other')) { d.on = null; fs.rmSync('/other'); } };
    fs.rmSync('/a'); fs.writeFileSync('/other', lots()); await fs.flush();
    await t.flush(dir, w); reset(fs); await t.refused(dir);
    const l = await reload(d, fs); console.log('P5 copied with the package, removed by the next refused batch, ' + who + ': /a=' + size(l, '/a') + ' /b=' + size(l, '/b')); l.closeAll();
  });
  it('chain ' + who, async () => {
    const { d, fs } = await world(); fs.mkdirSync('/app'); await fs.flush(); d.room = 256 * K;
    const t = side(make, fs), w = new AbortController().signal; await t.flush(dir, w);
    cache(fs); fs.mkdirSync('/app/x', { recursive: true }); fs.writeFileSync('/app/x/small', s('small')); await fs.flush();
    fs.mkdirSync('/app/y', { recursive: true }); fs.writeFileSync('/app/y/big', lots()); await fs.flush();
    await t.flush(dir, w); reset(fs); await t.refused(dir);
    const l = await reload(d, fs); console.log('P6 mkdir -p in both batches, ' + who + ': small=' + size(l, '/app/x/small')); l.closeAll();
  });
  it('three ' + who, async () => {
    const { d, fs } = await world(1500); const c = new AbortController(); const t = side(make, fs); await t.flush(dir, c.signal);
    d.room = 256 * K; cache(fs); fs.writeFileSync('/data', s('new')); await t.flush(dir, c.signal); reset(fs);
    let open = () => {}; let at = 0;
    d.on = (p: string[]) => { if (!p.includes('/data') || at) return; at = performance.now(); setTimeout(() => c.abort(), 50); return new Promise<void>((r) => { open = r; }); };
    await t.refused(dir); console.log('P3 closed while written again on a silent disk, ' + who + ': ' + Math.round(performance.now() - at) + ' ms, report time 1500'); open(); await fs.fence(); fs.closeAll();
  });
  it('four ' + who, async () => {
    const { d, fs } = await world(); const c = new AbortController(); const t = side(make, fs); await t.flush(dir, c.signal);
    d.room = 256 * K; cache(fs); fs.writeFileSync('/data', s('new')); await t.flush(dir, c.signal); reset(fs);
    d.on = () => sleep(20); let n = 0; const iv = setInterval(() => fs.writeFileSync('/w' + n++, s('w')), 5);
    const b = d.batches.length, t0 = performance.now(); let ended = false; const work = t.refused(dir).then(() => { ended = true; });
    await Promise.race([work, sleep(4000)]);
    console.log('P4 a program that keeps writing, ' + who + ': ended=' + ended + ' ms=' + Math.round(performance.now() - t0) + ' batches=' + (d.batches.length - b)); clearInterval(iv); c.abort(); await work; await fs.fence(); fs.closeAll();
  });
}
```

## Source: round 4

```ts
import { it, vi, afterEach } from 'vitest';
import { installOpfsFs } from '../../../vfs/src/opfs-storage.ts';
import { replicaRetry } from '../../../vfs/src/fs-sync.ts';
import { resetSyncMirror } from '../../../vfs/src/sync-mirror.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { twinSave as head } from './twin-save.ts';
import { twinSave as main } from './main-twin.ts';
afterEach(() => { resetSyncMirror(); vi.unstubAllGlobals(); });
const K = 1024, dir = '/.rifty-twins+x', s = (t: string) => new TextEncoder().encode(t), lots = (n = 512 * K) => new Uint8Array(n).fill(7);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function world(ms?: number) {
  const d: any = { room: Infinity, batches: [] as string[][], on: null };
  d.directory = nativeReplica(async (step: string, size: number) => {
    if (step !== 'segment.write') return;
    const paths = d.batches.at(-1);
    await d.on?.(paths);
    if (size > d.room) throw new DOMException('no room', 'QuotaExceededError');
  }, d.batches);
  const fs = (await installOpfsFs(d.directory, { layout: 'replica', ...(ms ? { ioReportTimeoutMs: ms } : {}) })).fsSync as any;
  fs.mkdirSync(dir);
  return { d, fs };
}
const side = (make: any, fs: any) => make({ flush: () => fs.flush(), fence: () => fs.fence(), retryReplica: replicaRetry(fs) }, '/.rifty-twins+');
const size = (fs: any, p: string) => { try { return fs.readFileBytesSync(p).length; } catch (e: any) { return e.code; } };
async function reload(d: any, fs: any) { fs.closeAll(); resetSyncMirror(); await sleep(20); return (await installOpfsFs(d.directory, { layout: 'replica' })).fsSync as any; }
const cache = (fs: any) => fs.writeFileSync(dir + '/native', lots(3072 * K));
const reset = (fs: any) => { fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir); };

type Case = { name: string; before: (f: any) => void; early: (f: any) => void; writes: (f: any) => void; look: string[]; during?: boolean };
const cases: Case[] = [
  { name: 'one moved dir, made again', before: (f) => { f.mkdirSync('/d'); f.writeFileSync('/d/big', lots()); }, early: (f) => f.renameSync('/d', '/d.old'), writes: (f) => { f.mkdirSync('/d'); f.writeFileSync('/d/x', s('x')); }, look: ['/d/big', '/d.old/big', '/d/x'] },
  { name: 'two big rewrite refused, then rotated', before: (f) => f.writeFileSync('/log', lots()), early: (f) => f.writeFileSync('/log', lots(600 * K)), writes: (f) => { f.renameSync('/log', '/log.1'); f.writeFileSync('/log', s('new')); }, look: ['/log', '/log.1'] },
  { name: 'three write during the first retry', before: () => {}, early: (f) => f.writeFileSync('/big', lots()), writes: (f) => { f.writeFileSync('/data', s('new')); f.writeFileSync('/big', lots(600 * K)); }, look: ['/data', '/edit'], during: true },
];
for (const c of cases) for (const [who, make] of [['main', main], ['HEAD', head], ['no twin', null]] as const)
  it(c.name + ' ' + who, async () => {
    const { d, fs } = await world(); c.before(fs); await fs.flush(); d.room = 256 * K;
    c.early(fs); await fs.flush();
    const w = new AbortController().signal;
    if (make) {
      const t = side(make, fs); await t.flush(dir, w); cache(fs); c.writes(fs); await t.flush(dir, w); reset(fs);
      if (c.during) d.on = (p: string[]) => { if (p.includes('/data')) { d.on = null; fs.writeFileSync('/edit', s('edit')); } };
      await t.refused(dir);
    } else { c.writes(fs); if (c.during) fs.writeFileSync('/edit', s('edit')); }
    await fs.flush();
    const l = await reload(d, fs); console.log('R4 ' + c.name + ' | ' + who + ': ' + c.look.map((p) => p + '=' + size(l, p)).join(' ')); l.closeAll();
  });
```

## Source: the retry without end, round 2

```ts
import { it, vi } from 'vitest';
import { installOpfsFs } from '../../../vfs/src/opfs-storage.ts';
import { replicaRetry } from '../../../vfs/src/fs-sync.ts';
import { resetSyncMirror } from '../../../vfs/src/sync-mirror.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { twinSave as head } from './twin-save.ts';
import { twinSave as main } from './main-twin.ts';
import { twinSave as r1 } from './r1-twin.ts';
const K = 1024, dir = '/.rifty-twins+x';
for (const [who, make] of [['main', main], ['r1', r1], ['HEAD', head]] as const)
  it(who, async () => {
    let room = Infinity, n = 0;
    const directory = nativeReplica(async (step: string, size: number) => {
      if (step !== 'segment.write') return;
      n++;
      if (size > room) throw new DOMException('no room', 'QuotaExceededError');
    });
    const fs = (await installOpfsFs(directory, { layout: 'replica' })).fsSync as any;
    fs.mkdirSync(dir); fs.mkdirSync('/old');
    for (const f of ['a', 'b', 'c']) fs.writeFileSync('/old/' + f, new Uint8Array(400 * K));
    await fs.flush(); room = 1024 * K;
    const stop = new AbortController();
    const t = (make as any)({ flush: () => fs.flush(), fence: () => fs.fence(), retryReplica: replicaRetry(fs), lstatSync: (p: string) => fs.lstatSync(p) }, '/.rifty-twins+');
    await t.flush(dir, stop.signal);
    fs.writeFileSync(dir + '/native', new Uint8Array(3072 * K)); fs.renameSync('/old', '/new');
    await t.flush(dir, stop.signal);
    fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir);
    const at = n, t0 = performance.now(); let ended = false;
    const work = t.refused(dir).then(() => { ended = true; });
    await Promise.race([work, new Promise((r) => setTimeout(r, 12000))]);
    const left: string[] = []; (await fs.flush()).anyFailure((p: string) => { left.push(p); return false; });
    console.log('LOOP ' + who + ': ended=' + ended + ' ms=' + Math.round(performance.now() - t0) + ' batches=' + (n - at) + ' unsaved=' + left.join(' '));
    stop.abort(); await work; fs.closeAll(); resetSyncMirror(); vi.unstubAllGlobals();
  });
```
