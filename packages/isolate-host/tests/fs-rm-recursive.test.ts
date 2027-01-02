/**
 * A recursive remove on the isolate host: the parity cases `fs/rm-recursive-*` by live `node` in a fresh
 * temp directory of their own and by a sandbox `exec`, stdout for stdout; and a tree of the sandbox's
 * template (the layered store) removed by every async form, as the same tree written by the guest.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import forms from '../../../tools/node-parity-runner/cases/fs/rm-recursive-forms.case.ts';
import openFile from '../../../tools/node-parity-runner/cases/fs/rm-recursive-open-file.case.ts';
import watch from '../../../tools/node-parity-runner/cases/fs/rm-recursive-watch.case.ts';
import type { ParityCase } from '../../../tools/node-parity-runner/src/types.ts';
import { createSandbox } from '../src/index.ts';
import { smallArtifact } from './small-template.ts';
import { nodeRun } from './support.ts';

async function inNode(text: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'fs-rm-recursive-'));
  try {
    writeFileSync(join(dir, 'main.cjs'), text);
    const r = await nodeRun(['main.cjs'], { cwd: dir, stdin: 'ignore', timeout: 60_000 });
    expect([r.status, r.stderr]).toEqual([0, '']);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function inIsolate(text: string, template?: Uint8Array): Promise<string> {
  const sb = await createSandbox(template === undefined ? {} : { template });
  try {
    await sb.writeFile('/workspace/main.cjs', text);
    const r = await sb.exec('main.cjs', { timeoutMs: 60_000 });
    expect([r.termination ?? r.exitCode, r.stderr]).toEqual([0, '']);
    return r.stdout;
  } finally {
    await sb.destroy();
  }
}

describe('fs/rm-recursive-* parity cases in the isolate', () => {
  for (const [name, c] of Object.entries<ParityCase>({ forms, openFile, watch }))
    it(name, { timeout: 120_000 }, async () => {
      const isolate = await inIsolate(c.code);
      const node = await inNode(c.code);
      expect(isolate).toBe(c.nodeDeclared?.(node) ?? node);
    });
});

const FILES = { 't/a/f': 'F', 't/b/c/d': 'D', 't/e': 'E', 'u/keep': 'K' };
const REMOVE = `const fs = require('node:fs');
process.removeAllListeners('warning'); process.on('warning', () => {});
const cb = (f) => new Promise((r) => f((e) => r(e ? e.code + ' ' + e.syscall : 'ok')));
const FORMS = {
  rm: () => cb((d) => fs.rm('/node_modules/t', { recursive: true, force: true }, d)),
  'rm without force': () => cb((d) => fs.rm('/node_modules/t', { recursive: true }, d)),
  'promises.rm': () => fs.promises.rm('/node_modules/t', { recursive: true }).then(() => 'ok', (e) => e.code),
  rmdir: () => cb((d) => fs.rmdir('/node_modules/t', { recursive: true }, d)),
  'promises.rmdir': () => fs.promises.rmdir('/node_modules/t', { recursive: true }).then(() => 'ok', (e) => e.code),
};
const [form, own] = process.argv.slice(2);
if (own === 'own') for (const [p, t] of Object.entries(${JSON.stringify(FILES)})) {
  fs.mkdirSync('/node_modules/' + p.slice(0, p.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync('/node_modules/' + p, t);
}
FORMS[form]().then((r) => console.log(form, r, fs.existsSync('/node_modules/t'),
  fs.readdirSync('/node_modules', { recursive: true }).sort().join()));
`;

it(
  'a tree of the template layer goes as one of the sandbox’s own',
  { timeout: 120_000 },
  async () => {
    const template = smallArtifact(FILES, 'rm-tree');
    for (const form of ['rm', 'rm without force', 'promises.rm', 'rmdir', 'promises.rmdir']) {
      const run = async (layered: boolean) => {
        const sb = await createSandbox(layered ? { template } : {});
        try {
          await sb.writeFile('/workspace/main.cjs', REMOVE);
          const r = await sb.exec('main.cjs', {
            args: [form, layered ? '' : 'own'],
            timeoutMs: 60_000,
          });
          return [r.exitCode, r.stdout, r.stderr];
        } finally {
          await sb.destroy();
        }
      };
      const own = await run(false);
      expect(own).toEqual([0, `${form} ok false u,u/keep\n`, '']);
      expect(await run(true)).toEqual(own);
    }
  },
);
