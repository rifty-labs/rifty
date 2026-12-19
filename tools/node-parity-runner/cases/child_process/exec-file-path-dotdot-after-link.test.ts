// `spawn`/`execFile` of a path with `..` after a link (no shell). Linux's execve walks it
// physically (`dir/../prog`, `dir -> deep/sub`: `deep/prog`, a node program; node then loads `prog`
// by name); rifty's child-command lookup walks it as execve does (`packages/shell/src/program-dirs.ts`
// `reach`) and hands node the path as written. The `exec` row (through `/bin/sh`):
// `exec-path-dotdot-after-link.case.ts`.
import { describe, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

const PATHS = ['./dir/../prog', 'dir/../prog', '/project/dir/../prog'];

const execFileThroughLink: ParityCase = {
  setup: {
    files: {
      'project/deep/sub/.keep': '',
      'project/deep/prog': "#!/usr/bin/env node\nconsole.log('deep');\n",
      'project/prog': "#!/nonexistent/interpreter\nconsole.log('top');\n",
    },
    links: { 'project/dir': 'deep/sub' },
  },
  cwd: '/project',
  code: `const cp=require('node:child_process');const fs=require('node:fs');
for(const p of ['deep/prog','prog'])fs.chmodSync(p,0o755);
const ROOT=fs.realpathSync('.');
const done=(r)=>new Promise((res)=>r((e,out)=>res(e?'error '+e.code:JSON.stringify(out))));
(async()=>{for(const raw of ${JSON.stringify(PATHS)}){const p=raw.replace('/project',ROOT);
 console.log('execFile',raw,await done((cb)=>cp.execFile(p,[],cb)));
 console.log('spawn',raw,await new Promise((res)=>cp.spawn(p,[]).on('error',(e)=>res('error '+e.code)).on('exit',(c)=>res('exit '+c))));}
 // Control: a plain node start.
 console.log('control',await done((cb)=>cp.execFile(process.execPath,['-e','console.log(1)'],cb)));
})();`,
  kind: 'child-worker',
  // Six starts and the control.
  expectedPhysicalWorkers: 7,
};

describe('execFile/spawn of a path with `..` after a link walk it as Linux', () => {
  it('dir/../prog × relative, ./-relative, absolute', async () => {
    const rows = (answer: (kind: string) => string) =>
      `${PATHS.flatMap((p) => [`execFile ${p} ${answer('execFile')}`, `spawn ${p} ${answer('spawn')}`]).join('\n')}\ncontrol "1\\n"\n`;
    const node = rows((kind) => (kind === 'execFile' ? '"top\\n"' : 'exit 0'));
    expect(await runInNode(execFileThroughLink)).toBe(node);
    expect(await runInRifty(execFileThroughLink)).toBe(node);
  }, 60_000);
});
