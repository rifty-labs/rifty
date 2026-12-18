import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const source = String.raw`
const fs=require('fs'), {spawnSync,spawn}=require('child_process');
const node=process.execPath, role=process.argv[2];
const put=(fd,s)=>fs.writeSync(fd,s+'\n');
function take(){
 const b=Buffer.alloc(1);
 return fs.readSync(0,b,0,1,null)?b.toString():'EOF';
}
function run(arg,options) {
 const r=spawnSync(node,[__filename,arg,'two words','','"quoted"'],{stdio:'inherit',encoding:'buffer',maxBuffer:1,...options});
 if(r.error)throw r.error;
 const {pid,...rest}=r;
 put(1,JSON.stringify([Object.keys(r),pid>0,rest]));
 return pid;
}
if(role==='leaf'){
 put(1,'leaf-out');put(2,'leaf-err');
 const first=take();fs.closeSync(0);
 fs.writeFileSync('marker',JSON.stringify([process.pid,process.ppid,first,process.argv.slice(3),process.env.PROBE,process.env.OMITTED]));
 setTimeout(()=>{put(1,'child-'+first);process.exitCode=7},5);
}else if(role==='middle'){
 put(2,'middle-before');
 const pid=run('leaf',{cwd:'child cwd',env:{PROBE:'yes'}});
 const [child,parent,...data]=JSON.parse(fs.readFileSync('child cwd/marker','utf8'));
 put(2,JSON.stringify([pid===child,process.pid===parent,...data]));
 put(2,'middle-'+take());fs.closeSync(0);
 process.exitCode=3;
}else if(role==='top'){
 fs.mkdirSync('child cwd',{recursive:true});
 let tick=false;setImmediate(()=>tick=true);
 process.env.OMITTED='x';
 process.stdout.write=process.stderr.write=()=>{throw Error('guest JS writer called')};
 put(1,'top-before');
 run('middle',{stdio:['inherit','inherit','inherit']});
 put(1,'top-'+take()+'-'+take()+'-'+tick);
 run('again');
}else if(role==='again'){
 put(2,'again');
}else if(role==='relaunch'){
 run('self');
}else if(role==='self'){
 const r=spawnSync(process.argv[0],[__filename,'relaunched'],{stdio:'inherit'});
 put(1,JSON.stringify([process.argv[0]===process.execPath,r.status,r.error?.code]));
}else if(role==='relaunched'){
 put(1,'relaunched');
}else if(role==='async'){
 const c=spawn(node,[__filename,'top'],{stdio:'inherit'});
 c.once('close',(code,signal)=>{
   process.exitCode=signal?1:code;
   fs.writeFileSync('closed','yes');
   const hold=setInterval(()=>{if(fs.existsSync('release'))clearInterval(hold)},10);
 });
}else if(role==='signal'){
 process.kill(process.pid,'SIGUSR2');
 setInterval(()=>{},1000);
}else if(role==='results'){
 run('signal');
 for(const [file,args,cwd] of [[node,['absent.cjs'],'.'],['./missing',['x'],'.'],[node,['x'],'absent'],[node,['x'],__filename]]){
   const r=spawnSync(file,args,{cwd,stdio:'inherit'});
   put(1,JSON.stringify([Object.keys(r),r.status,r.signal,r.pid>0,r.output,r.error?.code,r.error?.errno,r.error?.path===file,r.error?.spawnargs]));
 }
 run('again');
}else if(role==='blocked'){
 put(1,'waiting');
 take();
 put(2,'unexpected');
}else if(role==='cancel'){
 run('blocked');
 put(1,'resumed');
}else if(role==='cancel-nested'){
 run('cancel');
}else if(role==='kill'){
 const c=spawn(node,[__filename,'cancel'],{stdio:'pipe'});
 c.stdout.on('data',b=>{put(1,'saw '+b.toString().trim());c.kill('SIGTERM')});
 c.stderr.on('data',b=>put(2,b.toString()));
 c.on('close',(code,signal)=>{put(1,JSON.stringify([code,signal]));run('again')});
}else if(role==='guards'){
 const {execFileSync}=require('child_process');
 for(const [method,args,opts] of [
  [spawnSync,[__filename,'again'],{}],
  [spawnSync,[__filename,'again'],{stdio:['inherit','pipe','inherit']}],
  [spawnSync,[__filename,'again'],{stdio:'inherit',timeout:500}],
  [spawnSync,[__filename,'again'],{stdio:'inherit',input:'x'}],
  [spawnSync,['-e',''],{stdio:'inherit'}],
  [execFileSync,[__filename,'again'],{stdio:'inherit'}],
  [spawnSync,[__filename,'again'],{stdio:'inherit',killSignal:'bad'}],
  [spawnSync,[__filename,'again'],{stdio:'inherit',maxBuffer:'5'}]
 ]){
   try { method(node,args,opts); throw Error('unsupported child started') }
   catch(e){ if(e.name!=='NotImplementedError')throw e;put(1,e.name) }
 }
 try{run('again',{env:{BIG:'x'.repeat(2**20)}})}catch(e){put(1,e.code)}
 run('again');
}else if(role==='tail'){
 run('one');
 const bytes=fs.readFileSync(0);
 put(1,JSON.stringify([bytes.length,bytes.every((v,i)=>v===(i+1)%251),take()]));
}else if(role==='one'){
 put(1,'one-'+take());fs.closeSync(0);
}else if(role==='callback'){
 run('callback-one');
 put(1,'tail-'+fs.readFileSync(0,'utf8')+'-'+take());
}else if(role==='callback-one'){
 fs.read(0,Buffer.alloc(1),0,1,null,(err,n,b)=>{
   if(err)throw err;
   put(1,'read-'+n+'-'+b.toString());fs.closeSync(0);
 });
}else if(role==='quiet'){
 setTimeout(()=>{},1000);
}else if(role==='quiet-kill'||role==='quiet-fallback'){
 const fallback=role==='quiet-fallback';
 const src=fallback?new (require('stream').PassThrough)():process.stdin;
 const c=spawn(node,[__filename,'quiet'],{stdio:fallback?[src,'inherit','inherit']:'inherit'});
 c.once('close',(code,signal)=>put(1,JSON.stringify([code,signal])));
 if(!c.kill('SIGTERM'))throw Error('kill failed');
 src.on('data',b=>put(1,'read-'+b.length));
 if(fallback)src.write('ABC');
 else src.resume();
}else if(role==='shell-pump'){
 const c=spawn('sh',['-c','node main.cjs pump'],{stdio:'inherit'});
 c.once('close',(code,signal)=>{process.exitCode=signal?1:code});
}else if(role==='pump'){
 const hold=setInterval(()=>{
   if(!fs.existsSync('release'))return;
   clearInterval(hold);
   put(1,'received-'+fs.readFileSync(0).length+'-'+take());
 },10);
 setTimeout(()=>process.exit(2),20000).unref();
}else if(role==='park'){
 put(1,'parked');
 setInterval(()=>{},1000);
}else if(role==='nonreader'){
 put(1,'nonreader');
 const hold=setInterval(()=>{if(fs.existsSync('released'))clearInterval(hold)},10);
 setTimeout(()=>process.exit(2),15000).unref();
}else if(role==='bridge'){
 run('nonreader');
}else if(role==='shell-leaf'){
 put(1,'ready');
 let acknowledged=false;
 const hold=setInterval(()=>{
   if(!acknowledged&&fs.existsSync('sent')){
     acknowledged=true;
     put(1,'sent');
   }
   if(fs.existsSync('finish')){clearInterval(hold);process.exitCode=7}
 },10);
 setTimeout(()=>process.exit(2),15000).unref();
}else if(role==='shell-bridge'){
 const r=spawnSync(node,[__filename,'shell-leaf'],{stdio:'inherit'});
 process.exitCode=r.status??1;
}else if(role==='shell-kill'||role==='shell-exit'){
 const c=spawn('sh',['-c','node main.cjs shell-bridge'],{stdio:['pipe','pipe','inherit']});
 let out='',sent=false,finished=false;
 c.stdin.on('error',e=>put(1,'public-'+e.code));
 c.stdout.on('data',b=>{
   out+=b.toString();
   if(!sent&&out.includes('ready')){
     sent=true;
     c.stdin.write(Buffer.alloc(131072),err=>{
       if(err)throw err;
       fs.writeFileSync('sent','yes');
     });
   }
   if(!finished&&out.includes('sent')){
     finished=true;
     if(role==='shell-kill'&&!c.kill('SIGTERM'))throw Error('kill failed');
     fs.writeFileSync('finish','yes');
   }
 });
 c.once('close',(code,signal)=>{
   put(1,JSON.stringify([finished,code,signal]));
   const r=spawnSync(node,[__filename,'relaunched'],{stdio:'inherit'});
   put(1,'status-'+r.status);
 });
}else if(role==='forward'||role==='fallback'){
 const fallback=role==='fallback';
 const src=fallback?new (require('stream').PassThrough)():process.stdin;
 const c=spawn(node,[__filename,'bridge'],{stdio:fallback?[src,'inherit','inherit']:'inherit'});
 let bytes=0;
 const counted=b=>{
   bytes+=b.length;
   if(bytes===131072)c.kill('SIGTERM');
 };
 src.on('data',counted);
 if(fallback)process.stdin.on('data',b=>src.write(b));
 c.once('close',(code,signal)=>{
   fs.writeFileSync('released','yes');
   src.removeListener('data',counted);
   put(1,JSON.stringify([bytes,c.stdin===null,code,signal,src.listenerCount('data')]));
   run('again');
 });
}else if(role==='closed-input'){
 fs.closeSync(0);
 put(1,'closed-input');
 setInterval(()=>{},1000);
}else if(role==='public-pipe'){
 const c=spawn(node,[__filename,'closed-input']);
 c.stdin.once('error',e=>{put(1,'event-'+e.code);c.kill('SIGTERM')});
 c.stdout.once('data',()=>c.stdin.write('x',e=>put(1,'callback-'+e?.code)));
 c.once('close',(code,signal)=>{put(1,JSON.stringify([code,signal]));run('again')});
}else if(role==='stop'){
 fs.writeFileSync('resumed','no');
 // The caller also hosts a Worker. Its descendant barrier delays physical retirement.
 if(process.argv[3]==='descendant')spawn(node,[__filename,'park'],{stdio:'ignore'});
 try { spawnSync(node,[__filename,'park'],{stdio:'inherit'}) }
 finally { fs.writeFileSync('resumed','yes') }
}else if(role==='resize'){
 run('tty');
}else if(role==='tty'){
 if(!process.stdout.isTTY||!process.stderr.isTTY)throw Error('not a terminal');
 const hold=setInterval(()=>{},1000);
 process.stdout.on('resize',()=>{
  if(process.stdout.columns===119 && process.stdout.rows===42){
   put(2,'resized');clearInterval(hold);
  }
 });
 put(1,'resize-ready');
}else if(role==='raw'){
 run('raw-child');
 put(1,'caller-raw-'+process.stdin.isRaw);
}else if(role==='raw-child'){
 try{process.stdin.setRawMode(true);put(1,'raw-accepted')}
 catch(e){put(1,[process.stdin.isTTY,e.name,e.message,process.stdin.isRaw].join(' '))}
}else if(role==='reader'){
 const id=process.argv[3];
 const r=spawnSync('node',[__filename,'stream',id],{env:{PATH:'/bin:/usr/bin'},stdio:'inherit'});
 put(1,'status-'+r.status+'-'+take());
}else if(role==='stream'){
 const id=process.argv[3];
 let text='';
 process.stdin.on('data',b=>text+=b);
 process.stdin.on('end',()=>put(2,id+'='+text));
 put(1,'ready-'+id);
}else if(role==='redirect'){
 put(1,'pre');run('file');put(1,'post');
}else if(role==='file'){
 const out=process.stdout;
 out.write('file-'+(out instanceof require('stream').Writable && !out.isTTY && out.fd===1)+'\n');
 put(2,'diagnostic');
}
`;

function oracle(role: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'inherit-'));
  try {
    writeFileSync(join(cwd, 'main.cjs'), source);
    writeFileSync(join(cwd, 'release'), 'yes');
    const result = spawnSync(process.execPath, ['main.cjs', role], {
      cwd,
      input: 'ABC',
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.status, result.stderr).toBe(0);
    return result;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function liveForwardOracle() {
  const cwd = mkdtempSync(join(tmpdir(), 'inherit-forward-'));
  try {
    writeFileSync(join(cwd, 'main.cjs'), source);
    const child = spawn(process.execPath, ['main.cjs', 'forward'], { cwd, timeout: 20000 });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => {
      out += b;
    });
    child.stderr.on('data', (b) => {
      err += b;
    });
    child.stdout.once('data', () => child.stdin.end(Buffer.alloc(131072)));
    const status = await new Promise((resolve) => child.once('close', resolve));
    expect(status, err).toBe(0);
    expect(out).toContain('nonreader\n[131072,true,null,"SIGTERM",0]\n');
    return { out, err };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const options = {
  workspaceId: 'bu-spawn-sync-inherit',
  persistence: 'required',
  plan: {
    kind: 'node-cli',
    id: 'scratch',
    starterId: 'inherit',
    templateId: 'browser-unit:inherit',
    files: { '/package.json': '{"name":"inherit","private":true}', '/main.cjs': source },
    firstMaterialization: { kind: 'install' },
    entryPath: '/main.cjs',
  },
} as const;

async function live(page: Page, role: string) {
  return page.evaluate(
    async ({ url, role }) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      let out = '';
      let err = '';
      let order = '';
      let fed = false;
      const detach = terminal.attach((chunk: string, stream: string) => {
        if (stream === 'stdout') out += chunk;
        else err += chunk;
        order += chunk;
        if (!fed && out.includes('leaf-out') && err.includes('leaf-err')) {
          fed = true;
          void terminal.write('ABC').then(() => terminal.end());
        }
      });
      try {
        const run = terminal.run(`node main.cjs ${role}`);
        const exit = await run.exited;
        return { out, err, order, exit, fed };
      } finally {
        detach();
        await terminal.close();
      }
    },
    { url: sealedWorkbenchFixtureUrl, role },
  );
}

test.beforeEach(async ({ page }) => {
  await gotoHarness(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await bootOwner(page, options);
});
test.afterEach(async ({ page }) => closeOwner(page));

for (const role of ['top', 'async']) {
  test(`inherited descriptors stay live through nested spawnSync from ${role}`, async ({
    page,
  }) => {
    const expected = oracle(role);
    const initial = new Set(page.workers());
    const added = () => page.workers().filter((w) => !initial.has(w));
    const launcher = role === 'async' ? page.waitForEvent('worker') : undefined;
    // ADR-0548: prove every descendant gone before letting the outer launcher exit.
    async function release() {
      if (!launcher) return;
      await expect
        .poll(async () => (await readOwnerFile(page, '/scratch/closed')).text, { timeout: 30_000 })
        .toBe('yes');
      await expect.poll(() => added().length).toBe(1);
      expect(added()[0]).toBe(await launcher);
      await writeOwnerFile(page, '/scratch/release', 'yes');
    }
    const [result] = await Promise.all([live(page, role), release()]);
    expect(result.exit, JSON.stringify(result)).toEqual({ code: 0, signal: null });
    expect(result.fed).toBe(true);
    // The terminal echoes the typed ABC where Node's PTY does (ADR-0619;
    // terminal-tty/review/spawn-inherit: `leaf-err\r\nABCchild-A`); the pipe oracle has none.
    expect(result.out).toBe(expected.stdout.replace('child-A\n', 'ABCchild-A\n'));
    expect(result.err).toBe(expected.stderr);
    expect(result.order).toMatch(/^top-before\nmiddle-before\nleaf-out\nleaf-err\nABCchild-A\n/);
    await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
    await flushOwnerDurable(page);
    await closeOwner(page);
    await bootOwner(page, options);
    expect(
      JSON.parse((await readOwnerFile(page, '/scratch/child cwd/marker')).text).slice(2),
    ).toEqual(['A', ['two words', '', '"quoted"'], 'yes', null]);
  });
}

test('a signal and a missing script start a real process, failed starts have no PID', async ({
  page,
}) => {
  const expected = oracle('results');
  const run = await execLine(page, 'node main.cjs results');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toContain('absent.cjs');
  expect(run.out.split('\n').filter((line) => line.startsWith('[['))).toEqual(
    expected.stdout.trim().split('\n'),
  );
});

test('an inherited program can relaunch through process.argv[0]', async ({ page }) => {
  const expected = oracle('relaunch');
  const run = await execLine(page, 'node main.cjs relaunch');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toBe(expected.stdout);
});

test('redirected stdout keeps its file descriptor and stderr stays separate', async ({ page }) => {
  const run = await execLine(page, 'node main.cjs redirect > result');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toBe('diagnostic\n');
  expect((await readOwnerFile(page, '/scratch/result')).text).toMatch(
    /^pre\nfile-true\n\[.*\]\npost\n$/,
  );
});

test('stop a nested blocked read and reuse the terminal with fresh input', async ({ page }) => {
  const initial = new Set(page.workers());
  const result = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const terminal = fixture.currentProject().terminals.open();
    let out = '';
    let stopped = false;
    const detach = terminal.attach((s: string) => {
      out += s;
      if (!stopped && out.includes('waiting')) {
        stopped = true;
        void run.stop();
      }
    });
    const run = terminal.run('node main.cjs cancel-nested');
    try {
      const exit = await run.exited;
      const closed = await run.close();
      const second = terminal.run('node main.cjs top');
      await terminal.write('ABC');
      await terminal.end();
      return { exit, closed, second: await second.exited, out };
    } finally {
      detach();
      await terminal.close();
    }
  }, sealedWorkbenchFixtureUrl);
  expect(result.exit, JSON.stringify(result)).toEqual({ code: null, signal: 'SIGTERM' });
  expect(result.closed).toEqual(result.exit);
  expect(result.second.code, result.out).toBe(0);
  expect(result.out).toContain('top-C-EOF-false');
  expect(result.out).not.toMatch(/unexpected|resumed/);
  await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
});

test('kill a blocked async caller while the invoking process survives', async ({ page }) => {
  const initial = new Set(page.workers());
  const run = await execLine(page, 'node main.cjs kill');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toMatch(/^saw waiting\n\[null,"SIGTERM"\]\nagain\n/);
  await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
});

test('unsupported forms and ring overflow leave no child or output', async ({ page }) => {
  const run = await execLine(page, 'node main.cjs guards');
  expect(run.exit, run.out).toBe(0);
  expect(run.out.split('\n').slice(0, 10)).toEqual([
    ...Array(8).fill('NotImplementedError'),
    'ERINGPAYLOAD',
    'again',
  ]);
  expect(run.out.match(/again/g)).toHaveLength(1);
});

test('a child closing fd 0 preserves a write larger than the bounded pipe', async ({ page }) => {
  const output = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const terminal = fixture.currentProject().terminals.open();
    let out = '';
    const detach = terminal.attach((s: string) => {
      out += s;
    });
    try {
      // fd 0 a pipe, as the oracle's: this row is about the bounded pipe (ADR-0619).
      const run = terminal.run('node main.cjs tail', { stdinIsTTY: false });
      await terminal.write(Uint8Array.from({ length: 131072 }, (_, i) => i % 251));
      await terminal.end();
      return { exit: await run.exited, out };
    } finally {
      detach();
      await terminal.close();
    }
  }, sealedWorkbenchFixtureUrl);
  expect(output.exit.code, output.out).toBe(0);
  expect(output.out).toContain('one-\0\n');
  expect(output.out).toContain('[131071,true,"EOF"]');
});

test('a single callback read leaves the rest of the inherited input for the caller', async ({
  page,
}) => {
  const expected = oracle('callback');
  const run = await execLine(page, 'printf ABC | node main.cjs callback');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toBe(expected.stdout);
});

for (const pending of [false, true]) {
  test(`SIGTERM does not resume a blocked caller or leak a write error (pending=${pending})`, async ({
    page,
  }) => {
    const errors: string[] = [];
    const initial = new Set(page.workers());
    page.on('pageerror', (e) => errors.push(e.message));
    const result = await page.evaluate(
      async ({ url, pending }) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        let ready!: () => void;
        const parked = new Promise<void>((resolve) => {
          ready = resolve;
        });
        const detach = terminal.attach((s: string) => {
          if (s.includes('parked')) ready();
        });
        const run = terminal.run(pending ? 'node main.cjs stop' : 'node main.cjs stop descendant');
        try {
          await parked;
          if (pending) await terminal.write(new Uint8Array(131072));
          await run.stop();
          return { exit: await run.exited, closed: await run.close() };
        } finally {
          detach();
          await terminal.close();
        }
      },
      { url: sealedWorkbenchFixtureUrl, pending },
    );
    expect(result.exit).toEqual({ code: null, signal: 'SIGTERM' });
    expect(result.closed).toEqual(result.exit);
    expect((await readOwnerFile(page, '/scratch/resumed')).text).toBe('no');
    await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
    expect(errors).toEqual([]);
  });
}

for (const role of ['quiet-kill', 'quiet-fallback']) {
  test(`late input after a quiet Worker kill via ${role}`, async ({ page }) => {
    // Node only accepts descriptor-backed sources. Exercise the stream fallback separately.
    const expected = oracle('quiet-kill');
    expect(expected.stdout.split('\n').sort()).toEqual(['', '[null,"SIGTERM"]', 'read-3']);
    const initial = new Set(page.workers());
    const run = await execLine(page, `printf ABC | node main.cjs ${role}`);
    expect(run.exit, run.out).toBe(0);
    expect(run.out.split('\n').sort()).toEqual(expected.stdout.split('\n').sort());
    await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
  });
}

for (const role of ['shell-pump', 'pump']) {
  test(`late input after the private Worker pipe ends via ${role}`, async ({ page }) => {
    const initial = new Set(page.workers());
    const owner = role === 'shell-pump' ? page.waitForEvent('worker') : page.workers()[0]!;
    const terminal = await page.evaluateHandle(
      async ({ url, role }) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        const output: string[] = [];
        terminal.attach((s: string) => output.push(s));
        // fd 0 a pipe: this row is about the bounded private pipe (ADR-0619).
        const run = terminal.run(`node main.cjs ${role}`, { stdinIsTTY: false });
        return { terminal, run, output };
      },
      { url: sealedWorkbenchFixtureUrl, role },
    );
    try {
      await terminal.evaluate(({ terminal }) => terminal.write(new Uint8Array(131072)));
      const host = await owner;
      const url = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/kernel/src/process-manager.ts`;
      // Fault the real handle while the first write is still in flight. The next
      // source chunk must never be sent to the ended Writable.
      await expect
        .poll(
          () =>
            host.evaluate(async (url) => {
              const {
                globalProcessManager,
              }: typeof import('../../packages/kernel/src/process-manager.ts') = await import(
                /* @vite-ignore */ url
              );
              for (const child of globalProcessManager.list()) {
                if (child.kind !== 'worker' || !child.stdin().writableLength) continue;
                child.stdin().end();
                return child.stdin().writableEnded;
              }
              return false;
            }, url),
          { timeout: 10000 },
        )
        .toBe(true);
      const late = terminal.evaluate(({ terminal }) => terminal.write('late'));
      // The foreground pump waits for the pending write before its next read.
      if (role === 'shell-pump') await late;
      await writeOwnerFile(page, '/scratch/release', 'yes');
      await late;
      const result = await terminal.evaluate(async ({ run, output }) => ({
        exit: await run.exited,
        closed: await run.close(),
        out: output.join(''),
      }));
      expect(result.exit, JSON.stringify(result)).toEqual({ code: 0, signal: null });
      expect(result.closed).toEqual(result.exit);
      expect(result.out).toBe('received-131072-EOF\n');
    } finally {
      await terminal.evaluate(({ terminal }) => terminal.close());
      await terminal.dispose();
    }
    await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
  });
}

for (const role of ['forward', 'fallback']) {
  test(`the launcher survives a pending hidden stdin write on child-only cancellation via ${role}`, async ({
    page,
  }) => {
    const expected = await liveForwardOracle();
    const initial = new Set(page.workers());
    const result = await page.evaluate(
      async ({ url, role }) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        let out = '';
        let err = '';
        let ready!: () => void;
        const reading = new Promise<void>((resolve) => {
          ready = resolve;
        });
        const detach = terminal.attach((s: string, stream: string) => {
          if (stream === 'stdout') out += s;
          else err += s;
          if (out.includes('nonreader')) ready();
        });
        try {
          // fd 0 a pipe, as the oracle's: this row is about the bounded pipe (ADR-0619).
          const run = terminal.run(`node main.cjs ${role}`, { stdinIsTTY: false });
          await Promise.race([reading, run.exited]);
          await terminal.write(new Uint8Array(131072));
          await terminal.end();
          const exit = await run.exited;
          return { out, err, exit, closed: await run.close() };
        } finally {
          detach();
          await terminal.close();
        }
      },
      { url: sealedWorkbenchFixtureUrl, role },
    );
    expect(result.exit, JSON.stringify(result)).toEqual({ code: 0, signal: null });
    expect(result.closed).toEqual(result.exit);
    expect(result.out).toBe(expected.out);
    expect(result.err).toBe(expected.err);
    await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
  });
}

for (const role of ['shell-kill', 'shell-exit']) {
  test(`a pending shell stdin write preserves the child outcome on ${role}`, async ({ page }) => {
    const expected = oracle(role);
    const first = role === 'shell-kill' ? '[true,null,"SIGTERM"]' : '[true,7,null]';
    expect(expected.stdout).toBe(`${first}\nrelaunched\nstatus-0\n`);
    expect(expected.stderr).toBe('');
    const initial = new Set(page.workers());
    const run = await execLine(page, `node main.cjs ${role}`);
    expect(run.exit, run.out).toBe(0);
    expect(run.out).toBe(expected.stdout);
    await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
  });
}

test('a public child.stdin still reports its broken pipe', async ({ page }) => {
  const expected = oracle('public-pipe');
  expect(expected.stdout).toMatch(/^callback-EPIPE\nevent-EPIPE\n/);
  const run = await execLine(page, 'node main.cjs public-pipe');
  expect(run.exit, run.out).toBe(0);
  expect(run.out.replace('again\n', '')).toBe(expected.stdout);
  expect(run.out).toContain(expected.stderr);
});

test('terminal resize reaches the synchronous program while the caller is blocked', async ({
  page,
}) => {
  const result = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const terminal = fixture.currentProject().terminals.open();
    let out = '';
    const detach = terminal.attach((s: string) => {
      out += s;
      if (out === 'resize-ready\n') void terminal.resize(119, 42);
    });
    try {
      const exit = await terminal.run('node main.cjs resize').exited;
      return { exit, out };
    } finally {
      detach();
      await terminal.close();
    }
  }, sealedWorkbenchFixtureUrl);
  expect(result.exit.code, result.out).toBe(0);
  expect(result.out).toContain('resize-ready\nresized\n');
});

// Declared gap (compat process.md): Node's child takes the terminal raw; no owner applies it here.
test('a synchronous child refuses raw mode on the inherited terminal, loudly', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const terminal = fixture.currentProject().terminals.open();
    let out = '';
    const detach = terminal.attach((s: string) => {
      out += s;
    });
    try {
      const exit = await terminal.run('node main.cjs raw').exited;
      return { exit, out };
    } finally {
      detach();
      await terminal.close();
    }
  }, sealedWorkbenchFixtureUrl);
  expect(result.exit.code, result.out).toBe(0);
  expect(result.out.replaceAll('\r\n', '\n')).toContain(
    'true NotImplementedError Not implemented: process.stdin.setRawMode in a spawnSync child false\n',
  );
  expect(result.out).toContain('caller-raw-false');
});

test('simultaneous callers get only their own stream readiness, bytes and EOF', async ({
  page,
}) => {
  const initial = new Set(page.workers());
  const results = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    function open(id: string) {
      const terminal = fixture.currentProject().terminals.open();
      let out = '';
      let ready!: () => void;
      const reading = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const detach = terminal.attach((chunk: string) => {
        out += chunk;
        if (out.includes(`ready-${id}`)) ready();
      });
      const run = terminal.run(`node main.cjs reader ${id}`);
      return {
        reading,
        async finish(text: string) {
          await terminal.write(text);
          await terminal.end();
          const exit = await run.exited;
          return { out, exit };
        },
        async close() {
          detach();
          await terminal.close();
        },
      };
    }
    const a = open('one');
    const b = open('two');
    try {
      await Promise.all([a.reading, b.reading]);
      return [await b.finish('second'), await a.finish('first')];
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  }, sealedWorkbenchFixtureUrl);
  // The terminal echoes the typed text: Node under a PTY prints `ready-two\r\nsecondtwo=second`
  // (terminal-tty/review/spawn-inherit/r2/node-pty-reader.txt).
  expect(results).toEqual([
    { out: 'ready-two\nsecondtwo=second\nstatus-0-EOF\n', exit: { code: 0, signal: null } },
    { out: 'ready-one\nfirstone=first\nstatus-0-EOF\n', exit: { code: 0, signal: null } },
  ]);
  await expect.poll(() => page.workers().filter((w) => !initial.has(w)).length).toBe(0);
});

// The page observes the relaunch's physical end via a Web Lock it never releases.
// Its creator is the outer process, not the launcher waiting in spawnSync (#825).
test('the inherited relaunch after shell-kill releases its lock at exit', async ({ page }) => {
  const expected = oracle('shell-kill').stdout.replace('relaunched\n', 'relaunched\nlocked\n');
  await writeOwnerFile(
    page,
    '/scratch/main.cjs',
    `${source}
if(role==='outer'){
 const c=spawn(node,[__filename,'shell-kill'],{stdio:'inherit'});
 c.once('close',(code,signal)=>setTimeout(()=>process.exit(signal?1:code),200));
}else if(role==='relaunched'){
 const hold=setInterval(()=>{},1000);
 navigator.locks.request('sync-relaunch',()=>{
   put(1,'locked');
   clearInterval(hold);
   return new Promise(()=>{});
 });
}`,
  );
  const run = await execLine(page, 'node main.cjs outer');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toBe(expected);
  const held = await page.evaluate(async () =>
    (await navigator.locks.query()).held?.some((lock) => lock.name === 'sync-relaunch'),
  );
  expect(held).toBe(false);
});
