import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  runDefaultProjectOnce,
  writeOwnerFile,
} from './fixtures.ts';
import { assets } from './fixtures/pnpm-express/assets.ts';

const setup = `
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
const a = new DatabaseSync('./app.db');
a.exec('CREATE TABLE t(v); INSERT INTO t VALUES(42)');
const result = [existsSync('./app.db'), readFileSync('./app.db').subarray(0,15).toString()];
symlinkSync('app.db','alias.db');
const b = new DatabaseSync('alias.db',{timeout: 12});
result.push(b.prepare('SELECT v FROM t').get().v,b.prepare('pragma busy_timeout').get().timeout);
a.exec('BEGIN IMMEDIATE');
try { b.exec('BEGIN IMMEDIATE'); } catch(e) { result.push(e.code,e.errcode,e.errstr); }
a.exec('ROLLBACK');
b.exec('INSERT INTO t VALUES(1)');
a.close();
b.close();
result.push(existsSync('./app.db'));
const c = new DatabaseSync('./app.db');
result.push(c.prepare('SELECT sum(v) AS s FROM t').get().s);
c.close();
try { new DatabaseSync('missing/x.db'); } catch(e) { result.push(e.code,e.errcode); }
console.log('facts='+JSON.stringify(result));`;
const read = `
import {DatabaseSync} from 'node:sqlite';
const db = new DatabaseSync('./app.db');
console.log('sum='+db.prepare('SELECT sum(v) AS s FROM t').get().s);
db.close();`;
const options = {
  workspaceId: 'bu-sqlite-files',
  hiddenEmptyBoot: true,
  persistence: 'required',
} as const;

test('SQLite file, alias, contention, reopen, next command and OPFS reload match live Node', async ({
  page,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-sqlite-'));
  const oracle = (source: string) =>
    execFileSync(process.execPath, ['--input-type=module', '-e', source], {
      cwd,
      encoding: 'utf8',
    }).trim();
  try {
    const facts = oracle(setup);
    const sum = oracle(read);
    await gotoHarness(page);
    await bootOwner(page, options);
    await writeOwnerFile(page, '/scratch/write.mjs', setup);
    await writeOwnerFile(page, '/scratch/read.mjs', read);
    expect(await runDefaultProjectOnce(page)).toEqual({ code: 0, signal: null });
    const check = async (script: string, expected: string) => {
      const { exit, out } = await execLine(page, `node ${script}.mjs`);
      expect(exit, out).toBe(0);
      expect(out).toContain(expected);
    };
    await check('write', facts);
    await check('read', sum);
    await closeOwner(page);
    await page.reload();
    await bootOwner(page, options);
    await check('read', sum);
    await closeOwner(page);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

const poolWorker = `
import {DatabaseSync} from 'node:sqlite';
import {workerData,parentPort} from 'node:worker_threads';
const db=new DatabaseSync('./pool.db',{timeout:30000});
if(workerData===0){
  db.exec('PRAGMA cache_size=2; BEGIN IMMEDIATE; UPDATE t SET v=-v, pad=randomblob(3500)');
  parentPort.postMessage('spill');
  setInterval(()=>{},1000);
}else{
  db.prepare('INSERT INTO t VALUES(?,zeroblob(3500))').run(workerData);
  db.close();
  parentPort.postMessage('insert');
}`;
const pool = `
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {execSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
const db = new DatabaseSync('./pool.db');
db.exec('CREATE TABLE t(v INTEGER PRIMARY KEY, pad)');
function start(workerData){
  return new Promise((resolve,reject)=>{
    const w=new Worker(new URL('./pool-worker.mjs',import.meta.url),{workerData});
    w.once('message',()=>resolve(w));
    w.once('error',error=>reject(new Error('thread '+workerData,{cause:error})));
    w.once('exit',code=>reject(new Error('thread '+workerData+' exit before reply: '+code)));
  });
}
await Promise.all(Array.from({length:20},(_,i)=>start(i+1)));
const before=readFileSync('./pool.db');
const writer=await start(0);
if(!existsSync('./pool.db-journal')||before.equals(readFileSync('./pool.db')))throw Error('No page spill');
await writer.terminate();
console.log('recovered='+db.prepare('PRAGMA integrity_check').get().integrity_check);
db.exec('BEGIN IMMEDIATE; COMMIT');
db.close();
console.log(execSync('node verify.mjs').toString());`;
const verify = `
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync('./pool.db');
const rows=db.prepare('SELECT v FROM t WHERE pad=zeroblob(3500) ORDER BY v').all();
console.log('rows='+JSON.stringify(rows.map(r=>r.v)));
db.close();`;
test('20 Workers commit to one file, a killed writer rolls back and a child process reads every row', async ({
  page,
}) => {
  test.setTimeout(240000);
  // A Worker the browser could not load or keep dies without an error of its own (#1430).
  const browser: string[] = [];
  page.on('requestfailed', (r) => browser.push(`${r.failure()?.errorText} ${r.url()}`));
  page.on('response', (r) => r.status() >= 400 && browser.push(`${r.status()} ${r.url()}`));
  page.on('console', (m) => m.type() === 'error' && browser.push(m.text()));
  page.on('pageerror', (error) => browser.push(String(error.stack)));
  // From the dev server these Workers load ~12 000 modules and Chromium refuses some (#1430).
  const outdir = mkdtempSync(resolve('node_modules/sqlite-workers-'));
  try {
    const workerAssets = await assets(outdir);
    await gotoHarness(page);
    await bootOwner(page, { ...options, workspaceId: 'bu-sqlite-race', workerAssets });
    try {
      await writeOwnerFile(page, '/scratch/pool-worker.mjs', poolWorker);
      await writeOwnerFile(page, '/scratch/pool.mjs', pool);
      await writeOwnerFile(page, '/scratch/verify.mjs', verify);
      expect(await runDefaultProjectOnce(page)).toEqual({ code: 0, signal: null });
      browser.length = 0;
      const { exit, out } = await execLine(page, 'node pool.mjs');
      expect(exit, [out, ...browser].join('\n')).toBe(0);
      expect(out).toContain('recovered=ok');
      expect(out).toContain('rows=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20]');
    } finally {
      await closeOwner(page);
    }
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});

test('WAL inputs fail on open without changing the bytes and a failed read releases its lock', async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-wal-'));
  try {
    const wal = execFileSync(
      process.execPath,
      [
        '-e',
        `
      const db=new (require('node:sqlite').DatabaseSync)('node.db');
      db.exec('PRAGMA journal_mode=WAL;CREATE TABLE t(v);INSERT INTO t VALUES(7)');
      db.close();
      process.stdout.write(require('node:fs').readFileSync('node.db').toString('base64'));`,
      ],
      { cwd: dir, encoding: 'utf8' },
    );
    await gotoHarness(page);
    await bootOwner(page, { ...options, workspaceId: 'bu-sqlite-wal' });
    await writeOwnerFile(
      page,
      '/scratch/wal.mjs',
      `
      import {DatabaseSync} from 'node:sqlite';
      import {readFileSync,writeFileSync} from 'node:fs';
      const input=Buffer.from('${wal}','base64');
      writeFileSync('node.db',input);
      writeFileSync('live.db-wal',input);
      for(const path of ['node.db','live.db']){
        try{new DatabaseSync(path);}catch(e){console.log(path+'='+e.name);}
      }
      if(!readFileSync('node.db').equals(input))throw Error('changed WAL input');
      const a=new DatabaseSync('a.db');
      const b=new DatabaseSync('a.db');
      console.log('mode='+a.prepare('PRAGMA journal_mode=WAL').get().journal_mode);
      a.exec('CREATE TABLE t(v);INSERT INTO t VALUES(9007199254740992)');
      for(const method of ['get','all']){
        try{a.prepare('SELECT v FROM t')[method]();}catch(e){if(e.code!=='ERR_OUT_OF_RANGE')throw e;}
        b.exec('BEGIN EXCLUSIVE;ROLLBACK');
      }
      console.log('checked');
      a.close();b.close();`,
    );
    expect(await runDefaultProjectOnce(page)).toEqual({ code: 0, signal: null });
    const { exit, out } = await execLine(page, 'node wal.mjs');
    expect(exit, out).toBe(0);
    expect(out).toContain('node.db=NotImplementedError');
    expect(out).toContain('live.db=NotImplementedError');
    expect(out).toContain('mode=delete');
    expect(out).toContain('checked');
    await closeOwner(page);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const waitWriter = `
import {parentPort,workerData as flag} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {closeSync,existsSync,fsyncSync,openSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
// timeout: COMMIT can meet the parent's busy-retry SHARED lock; without it Node's COMMIT is SQLITE_BUSY by timing (#918).
const db=new DatabaseSync('./wait.db',{timeout:1500});
db.exec('BEGIN IMMEDIATE;INSERT INTO t VALUES(9)');
parentPort.postMessage('locked');
while(Atomics.load(flag,0)===0)Atomics.wait(flag,0,0);
while(Atomics.load(flag,0)===1){
  statSync('wait.db');
  Atomics.add(flag,1,1);
}
// The parent now blocks in its busy wait. Any file work must still reach the owner.
writeFileSync('work.txt','x');
const fd=openSync('work.txt','r+');fsyncSync(fd);closeSync(fd);
renameSync('work.txt','done.txt');
if(readFileSync('done.txt','utf8')!=='x'||!readdirSync('.').includes('done.txt'))throw Error('work');
rmSync('done.txt');
if(existsSync('done.txt'))throw Error('work left');
// So must a module load: an ES module large enough to ask the session's ESM transform store (ADR-0631).
if((await import('./big.mjs')).pad.length!==70000)throw Error('big');
db.exec('COMMIT');db.close();`;
const waitBig = `export const pad='${'x'.repeat(70_000)}';\n`;
const waitRelay = `
import {Worker,parentPort,workerData} from 'node:worker_threads';
const w=new Worker(new URL('./writer.mjs',import.meta.url),{workerData});
w.on('message',msg=>parentPort.postMessage(msg));

w.once('exit',()=>parentPort.close());`;
const waitParent = `
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync('./wait.db',{timeout:1500});
db.exec('CREATE TABLE t(v)');
for(const script of ['./writer.mjs','./relay.mjs']){
  const flag=new Int32Array(new SharedArrayBuffer(8));
  const w=new Worker(new URL(script,import.meta.url),{workerData:flag});
  const message=()=>new Promise((resolve,reject)=>{
    w.once('message',resolve);w.once('error',reject);
  });
  await message();
  db.exec('PRAGMA busy_timeout=150');
  Atomics.store(flag,0,1);Atomics.notify(flag,0);
  const start=performance.now();
  try{db.exec('BEGIN IMMEDIATE');throw Error('competing writer admitted');}
  catch(e){
    const elapsed=performance.now()-start;
    if(e.errcode!==5||elapsed<130||elapsed>450)throw Error('busy: '+e.message+' after '+elapsed);
    console.log('busy='+e.errcode);
  }
  if(!Atomics.load(flag,1))throw Error('no traffic');
  db.exec('PRAGMA busy_timeout=1500');
  Atomics.store(flag,0,2);
  db.exec('BEGIN IMMEDIATE; COMMIT');
  console.log('sum='+db.prepare('SELECT sum(v) AS s FROM t').get().s);
}
db.close();`;

test('SQLite busy wait relays child and grandchild storage and module loads within the Node timeout', async ({
  page,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), 'sqlite-busy-'));
  try {
    const files = {
      'writer.mjs': waitWriter,
      'relay.mjs': waitRelay,
      'parent.mjs': waitParent,
      'big.mjs': waitBig,
    };
    for (const [name, source] of Object.entries(files)) writeFileSync(join(cwd, name), source);
    const expected = execFileSync(process.execPath, ['parent.mjs'], {
      cwd,
      encoding: 'utf8',
    }).trim();
    await gotoHarness(page);
    await bootOwner(page, { ...options, workspaceId: 'bu-sqlite-wait', persistence: 'ephemeral' });
    for (const [name, source] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, source);
    expect(await runDefaultProjectOnce(page)).toEqual({ code: 0, signal: null });
    const { exit, out } = await execLine(page, 'node parent.mjs');
    expect(exit, out).toBe(0);
    expect(out.replaceAll('\r', '')).toContain(expected);
    await closeOwner(page);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
