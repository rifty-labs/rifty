// `link(2)` of a file on a filesystem without hard links (rifty's, ADR-0596 §6): Node's answer is
// read live on Linux's `mqueue`, which has none and is writable to all; elsewhere (no
// `/dev/mqueue`) only rifty's half runs, against the same line.
import { randomUUID } from 'node:crypto';
import { constants, accessSync, linkSync, unlinkSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runInRifty } from '../../src/run-in-rifty.ts';

const line = (from: string, to: string) =>
  JSON.stringify([
    { errno: -1, code: 'EPERM', syscall: 'link', path: from, dest: to },
    `EPERM: operation not permitted, link '${from}' -> '${to}'`,
  ]);

function mqueue(): boolean {
  try {
    accessSync('/dev/mqueue', constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

describe('link of a file where the filesystem has no hard links', () => {
  it.runIf(mqueue())('Node on mqueue', () => {
    const from = `/dev/mqueue/rifty-${randomUUID()}`;
    const to = `${from}-link`;
    writeFileSync(from, '');
    try {
      linkSync(from, to);
      expect.unreachable('mqueue made a hard link');
    } catch (error) {
      expect(JSON.stringify([error, (error as Error).message])).toBe(line(from, to));
    } finally {
      unlinkSync(from);
    }
  });

  it('rifty: a file, a link (dangling too), every form; nothing is made', async () => {
    const code = `const fs=require('fs');const out=(e)=>console.log(e?JSON.stringify([e,e.message]):'ok');
fs.writeFileSync('/f','F');fs.symlinkSync('/nope','/ln');
for(const p of ['/f','/ln'])try{fs.linkSync(p,'/n');out()}catch(e){out(e)}
fs.promises.link('/f','/n').then(()=>out(),out).then(()=>fs.link('/f','/n',(e)=>{out(e);console.log(fs.existsSync('/n'))}));`;
    const f = line('/f', '/n');
    expect(await runInRifty({ code })).toBe(`${f}\n${line('/ln', '/n')}\n${f}\n${f}\nfalse\n`);
  });
});
