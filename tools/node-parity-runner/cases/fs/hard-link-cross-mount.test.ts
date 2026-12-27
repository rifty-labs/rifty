// `link(2)` whose two names are on different mounts (ADR-0596 §6 correction 2026-12-27). Node's
// answer is read live on Linux: the case's temp dir and `/dev/shm` (two mounts), `/dev/mqueue` (a
// third, without hard links), a read-only mount when the machine has one. Rifty's: the Workbench
// guest namespace (`RunInRiftyOptions.guestMounts`): project, `/tmp`, `/home/rifty`, a read-only twin.
import { randomUUID } from 'node:crypto';
import {
  constants,
  accessSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { normalise } from '../../src/diff.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

/**
 * `b`: another mount; `q`: a third, without hard links; `r`/`e`: a read-only mount and an entry of it;
 * `h`: a directory on the root's filesystem (Linux; rifty: above every mount).
 */
interface Places {
  readonly b: string;
  readonly h: string | null;
  readonly q: string | null;
  readonly r: string | null;
  readonly e: string | null;
}

const writable = (path: string): boolean => {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/** A read-only mount (`/proc/self/mountinfo`) with an entry to aim at, or `null`. */
function readOnlyMount(): { r: string; e: string } | null {
  let info: string;
  try {
    info = readFileSync('/proc/self/mountinfo', 'utf8');
  } catch {
    return null;
  }
  for (const line of info.split('\n')) {
    const [, , , , point, options] = line.split(' ');
    if (!point || !options?.split(',').includes('ro') || point.includes('\\')) continue;
    try {
      const name = readdirSync(point).sort()[0];
      if (name !== undefined) return { r: point, e: `${point}/${name}` };
    } catch {}
  }
  return null;
}

// A place's own path printed by its name: the paths differ between the hosts, the answers may not.
const show = `const names=[[E,'<E>'],[R,'<R>'],[Q,'<Q>'],[B,'<B>']].filter(([p])=>p);
const tag=(s)=>names.reduce((t,[p,n])=>t.split(p).join(n),s);
const show=(e)=>e?tag(JSON.stringify([e.name,Object.entries(e),e.message])):'ok';`;

function linkCase({ b, h, q, r, e }: Places): ParityCase {
  const places = JSON.stringify([b, h, q, r, e]);
  return {
    cwd: '/home/project',
    code: `const fs=require('fs');const [B,H,Q,R,E]=${places};const A='a';
${show}
for(const d of [A,B]){fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/f','F');fs.writeFileSync(d+'/e','E');fs.mkdirSync(d+'/d');
 fs.symlinkSync('nowhere',d+'/dangling');fs.symlinkSync('loop',d+'/loop');}
if(Q)fs.writeFileSync(Q+'-a','');
const rows=[];
for(const [X,Y] of [[A,B],[B,A]])rows.push([X+'/f',Y+'/n'],[X+'/d',Y+'/n'],[X+'/none',Y+'/n'],[X+'/f/x',Y+'/n'],[X+'/f/',Y+'/n'],
 [X+'/f',Y+'/e'],[X+'/f',Y+'/d'],[X+'/f',Y+'/n/'],[X+'/f',Y+'/e/'],[X+'/f',Y+'/none/n'],[X+'/f',Y+'/e/n'],
 [X+'/dangling',Y+'/n'],[X+'/loop',Y+'/n'],[X+'/loop/x',Y+'/n'],[X+'/dangling/x',Y+'/n'],
 [X+'/f',Y+'/dangling'],[X+'/f',Y+'/loop'],[X+'/f',Y+'/loop/n'],[X+'/f',Y+'/dangling/n'],[X+'/none',Y+'/e'],[X+'/none',Y+'/none/n'],
 [X+'/f',Y],[X+'/d/',Y+'/n']);
// One mount: a directory's EPERM (Linux on every filesystem), a file's on mqueue below.
rows.push([A+'/d',A+'/n'],[B+'/d',B+'/n']);
// Above every mount, both names (Linux: the root's filesystem): EPERM — uid 0 for a directory,
// others by protected_hardlinks (0: EACCES). Not / itself, which uid 0 in a container reads EACCES.
if(H)rows.push([H,'/rifty-link-new']);
// Above every mount against another, either way (Linux: the root's filesystem; a new name in its
// unwritable directory): EXDEV.
rows.push([B+'/f','/rifty-link-new'],['/',B+'/n']);
// A symlinked directory onto the other mount: the walks, not the names asked, choose the mount.
fs.symlinkSync(B,A+'/B');
rows.push([A+'/B/f',A+'/n'],[A+'/B/',A+'/n'],[A+'/f',A+'/B/n'],[B+'/d',A+'/B/n'],[A+'/B',B+'/n']);
if(Q)rows.push([A+'/f',Q+'-b'],[A+'/f',Q+'-a'],[A+'/f',Q+'-b/'],[Q+'-a',A+'/n'],[Q+'-a',B+'/n'],[Q+'-a',Q+'-b']);
// A free name on it: Linux EROFS, rifty EPERM (backlog/runtime-js/fs-link-onto-read-only-mount-erofs).
if(R)rows.push([A+'/f',E],[A+'/f',R+'/rifty-link-new/'],[A+'/f',R+'/rifty-none/n'],[E,A+'/n']);
console.log('rows',rows.length,'mqueue',!!Q,'read-only',!!R,'root fs',!!H);
const sync=(r)=>{try{fs.linkSync(...r);return 'ok'}catch(e){return show(e)}};
(async()=>{
 for(const r of rows){
  const s=sync(r);
  const c=await new Promise((done)=>fs.link(...r,(e)=>done(show(e))));
  const p=await fs.promises.link(...r).then(()=>'ok',show);
  console.log(tag(JSON.stringify(r)),s,c===s&&p===s?'':'callback '+c+' promise '+p);
 }
 console.log(fs.readdirSync(A).sort().join(),fs.readdirSync(B).sort().join(),Q?fs.existsSync(Q+'-b'):'');
})();`,
  };
}

/** `path_link` (uvwasi): preopens `/a` (the case's `a`), `/b` on another mount. */
function wasiCase({ b }: Places): ParityCase {
  return {
    cwd: '/home/project',
    code: `process.removeAllListeners('warning');
const fs=require('fs');const {WASI}=require('node:wasi');const B=${JSON.stringify(b)};
fs.mkdirSync('a');fs.mkdirSync(B,{recursive:true});const A=fs.realpathSync('a');
for(const d of [A,B]){fs.writeFileSync(d+'/f','F');fs.writeFileSync(d+'/e','E');fs.symlinkSync('loop',d+'/loop');}
const instance=new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(
 [0,97,115,109,1,0,0,0,5,3,1,0,1,7,10,1,6,109,101,109,111,114,121,2,0])));
const wasi=new WASI({version:'preview1',preopens:{'/a':A,'/b':B}});
wasi.initialize(instance);
const bytes=new Uint8Array(instance.exports.memory.buffer);
const put=(at,t)=>{bytes.set(new TextEncoder().encode(t),at);return [at,t.length]};
const link=(fa,a,fb,b)=>wasi.wasiImport.path_link(fa,0,...put(12000,a),fb,...put(13000,b));
const rows=[[3,'f',4,'n'],[3,'missing',4,'n'],[3,'f',4,'e'],[3,'f',4,'x/n'],[3,'loop',4,'n'],[3,'loop/x',4,'n'],[4,'f',3,'n']];
for(const r of rows)console.log(JSON.stringify(r),link(...r));
console.log('rename',wasi.wasiImport.path_rename(3,...put(12000,'f'),4,...put(13000,'n')));
console.log(fs.readdirSync('a').sort().join(),fs.readdirSync(B).sort().join());`,
  };
}

// Linux's oracle needs two devices: one is a loud red, never a skip.
const twoMounts = () => writable('/dev/shm') && statSync(tmpdir()).dev !== statSync('/dev/shm').dev;

describe.runIf(process.platform === 'linux')('link across mounts answers as Linux', () => {
  const id = randomUUID();
  const mqueue = writable('/dev/mqueue');
  const readOnly = readOnlyMount();
  const node: Places = {
    b: `/dev/shm/rifty-${id}`,
    h: statSync('/home').dev === statSync('/').dev ? '/home' : null,
    q: mqueue ? `/dev/mqueue/rifty-${id}` : null,
    r: readOnly?.r ?? null,
    e: readOnly?.e ?? null,
  };
  const rifty: Places = {
    b: '/tmp/b',
    h: '/home',
    q: mqueue ? '/home/rifty/q' : null,
    r: readOnly ? '/ro' : null,
    e: readOnly ? '/ro/f' : null,
  };

  /** Node's answer, then rifty's in this realm and in a disposable Worker's (`patchesSharedRealm`). */
  async function both(make: (places: Places) => ParityCase): Promise<[string, string, string]> {
    expect(twoMounts(), `${tmpdir()} and a writable /dev/shm on two devices`).toBe(true);
    mkdirSync(node.b);
    try {
      const expected = normalise(await runInNode(make(node)));
      const here = normalise(await runInRifty(make(rifty), { guestMounts: true }));
      const worker: ParityCase = { ...make(rifty), patchesSharedRealm: true };
      return [expected, here, normalise(await runInRifty(worker, { guestMounts: true }))];
    } finally {
      rmSync(node.b, { recursive: true, force: true });
      if (node.q) for (const name of ['-a', '-b']) rmSync(`${node.q}${name}`, { force: true });
    }
  }

  it('fs.link, fs.linkSync, fs.promises.link', async () => {
    const [expected, ...actual] = await both(linkCase);
    console.log(`rows ran: mqueue ${mqueue}, read-only ${readOnly?.r ?? 'none'}`);
    expect(expected).toContain('EXDEV');
    expect(actual).toEqual([expected, expected]);
  }, 90_000);

  it('WASI path_link across two preopens', async () => {
    const [expected, ...actual] = await both(wasiCase);
    expect(expected).toContain(' 75');
    expect(actual).toEqual([expected, expected]);
  }, 90_000);
});
