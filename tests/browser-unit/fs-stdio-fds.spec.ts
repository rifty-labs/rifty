import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

const probes = {
  'destroying stdin leaves queued bytes on fd 0': `const fs=require('fs');
process.stdin.once('close',()=>{
  const b=Buffer.alloc(3), fifo=fs.fstatSync(0).isFIFO();
  const n=fs.readSync(0,b,0,3,null);
  fs.writeFileSync('result.json',JSON.stringify({fifo,n,text:b.toString()}));
});
process.stdin.destroy();`,
  'paused stdin supports explicit iteration': `const fs=require('node:fs');
process.stdin.pause();
(async()=>{
  let text='';
  for await (const chunk of process.stdin) text+=chunk;
  fs.writeFileSync('result.json', JSON.stringify({text}));
})();`,
  'fd output ignores public stream method replacement': `const fs=require('fs');
const write=process.stdout.write;process.stdout.write=()=>true;
fs.writeSync(1,'descriptor');process.stdout.write=write;
fs.writeFileSync('result.json','{}');`,
  'sync stdin and EOF': `const fs=require('fs'),b=Buffer.alloc(2);
const n=fs.readSync(0,b,0,2,null);const tail=fs.readFileSync(0,'utf8');
const eof=fs.readFileSync(0,'utf8');fs.closeSync(0);let closed;
try{fs.readSync(0,b,0,1,null)}catch(e){closed=e.code;}
fs.writeFileSync('result.json',JSON.stringify({head:b.toString('utf8',0,n),tail,eof,closed}));`,
  'async fd shares stdin with stream': `const fs=require('fs'),b=Buffer.alloc(2);
fs.read(0,b,0,2,null,(err,n,buffer)=>{
if(err)throw err;let tail='';process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>tail+=chunk);
process.stdin.on('end',()=>fs.writeFileSync('result.json',JSON.stringify({head:buffer.toString('utf8',0,n),tail})));
});`,
  'stdio fstat and ordered writes': `const fs=require('fs');
const stats=[0].map(fd=>{const s=fs.fstatSync(fd);return [s.isFIFO(),s.isFile(),s.isCharacterDevice(),s.mode & 0o170000]});
const n=fs.writeSync(1,'OUT');process.stdout.write('NEXT');
fs.write(1,Buffer.from('END'),0,3,null,(err,count)=>{
if(err)throw err;fs.writeFileSync('result.json',JSON.stringify({stats,n,count}));
});`,
};
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
for (const [name, source] of Object.entries(probes)) {
  test(`stdio fd parity: ${name}`, async ({ page }) => {
    const root = mkdtempSync(join(tmpdir(), 'rifty-stdio-fd-'));
    writeFileSync(join(root, 'probe.cjs'), source);
    // Real shell pipes on both sides; spawn's socketpair would be a different fstat oracle.
    execFileSync(
      'sh',
      ['-c', `printf 'abcd\\n' | ${quote(process.execPath)} probe.cjs | cat > output`],
      { cwd: root, timeout: 10_000 },
    );
    const oracle = JSON.parse(readFileSync(join(root, 'result.json'), 'utf8'));
    const output = readFileSync(join(root, 'output'), 'utf8');
    rmSync(root, { recursive: true, force: true });
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `bu-fs-stdio-${name.replaceAll(' ', '-')}`,
      persistence: 'ephemeral',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'stdio-fd',
        templateId: 'browser-unit:stdio-fd',
        files: { '/package.json': '{"name":"stdio-fd","private":true}', '/probe.cjs': source },
        firstMaterialization: { kind: 'install' },
        entryPath: '/probe.cjs',
      },
    });
    try {
      const run = await execLine(page, 'echo abcd | node probe.cjs | cat > output');
      expect(run.exit, run.out).toBe(0);
      const result = await readOwnerFile(page, '/scratch/result.json');
      expect(result.ok, `${run.out}\n${result.error}`).toBe(true);
      expect(JSON.parse(result.text)).toEqual(oracle);
      const actual = await readOwnerFile(page, '/scratch/output');
      expect(actual.ok, actual.error).toBe(true);
      expect(actual.text).toBe(output);
    } finally {
      await closeOwner(page);
    }
  });
}

test('piped stdin keeps every Buffer and its exact backing store through EOF', async ({ page }) => {
  const reader = `
    const chunks = [];
    process.stdin.on('data', b => chunks.push(b));
    process.stdin.on('end', () => {
      const stores = new Set();
      let total = 0;
      for (const b of chunks) {
        if (!Buffer.isBuffer(b) || b.byteOffset !== 0 || b.buffer.byteLength !== b.length ||
            stores.has(b.buffer)) throw Error('input store');
        stores.add(b.buffer);
        for (const byte of new Uint8Array(b.buffer, b.byteOffset, b.length)) {
          if (byte !== (total++ >>> 16)) throw Error('corrupt chunk');
        }
      }
      process.stdout.write(String(total) + ' ' + String(chunks.length > 1));
    });
  `;
  const writer = `
    const c = require('child_process').spawn('node', ['reader.cjs']);
    const data = Buffer.alloc(16 * 65536);
    for (let i = 0; i < 16; i++) data.fill(i, i * 65536, (i + 1) * 65536);
    c.stdout.pipe(process.stdout);
    c.stderr.pipe(process.stderr);
    c.stdin.end(data);
  `;
  const root = mkdtempSync(join(tmpdir(), 'rifty-stdin-store-'));
  try {
    writeFileSync(join(root, 'reader.cjs'), reader);
    writeFileSync(join(root, 'writer.cjs'), writer);
    const oracle = execFileSync(process.execPath, ['writer.cjs'], { cwd: root, encoding: 'utf8' });
    expect(oracle.trim()).toBe('1048576 true');
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'bu-stdin-stores',
      persistence: 'ephemeral',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'stdio-fd',
        templateId: 'browser-unit:stdio-fd',
        files: {
          '/package.json': '{"name":"stdio-fd","private":true}',
          '/reader.cjs': reader,
          '/writer.cjs': writer,
        },
        firstMaterialization: { kind: 'install' },
        entryPath: '/writer.cjs',
      },
    });
    try {
      const run = await execLine(page, 'node writer.cjs');
      expect(run.exit, run.out).toBe(0);
      expect(run.out.trim()).toBe(oracle.trim());
    } finally {
      await closeOwner(page);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A terminal stays open. The answer must release the prompt without EOF or a second key.
for (const op of ['data', 'line', 'question', 'sh', 'inherit']) {
  test(`terminal stdin exits after one answer via ${op}`, async ({ page }) => {
    const prompt = `
      const op = process.argv[2], input = process.stdin;
      if (op === 'sh' || op === 'inherit') {
        const shell = op === 'sh';
        const command = shell ? 'sh' : process.execPath;
        const args = shell ? ['-c', 'node prompt.cjs question'] : [__filename, 'question'];
        require('child_process').spawn(command, args, { stdio: 'inherit' })
          .on('close', code => { process.exitCode = code; });
      } else {
        if (op === 'data') input.once('data', chunk => {
          input.pause();
          console.log('answer=' + String(chunk).trim());
        });
        else {
          const rl = require('readline').createInterface({ input });
          const done = line => { console.log('answer=' + line); rl.close(); };
          if (op === 'line') rl.once('line', done);
          else rl.question('?', done);
        }
        console.log('ready');
      }
    `;
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `bu-stdin-prompt-${op}`,
      persistence: 'ephemeral',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'stdio-fd',
        templateId: 'browser-unit:stdio-fd',
        files: { '/package.json': '{"name":"stdio-fd","private":true}', '/prompt.cjs': prompt },
        firstMaterialization: { kind: 'install' },
        entryPath: '/prompt.cjs',
      },
    });
    try {
      const result = await page.evaluate(
        async ({ url, op }) => {
          const fixture = await import(/* @vite-ignore */ url);
          const terminal = fixture.currentProject().terminals.open();
          let out = '';
          let sent = false;
          const detach = terminal.attach((text: string) => {
            out += text;
            if (!sent && out.includes('ready')) {
              sent = true;
              void terminal.write('one\n');
            }
          });
          try {
            const exit = await terminal.run(`node prompt.cjs ${op}`).exited;
            return { exit, out };
          } finally {
            detach();
            await terminal.close();
          }
        },
        { url: sealedWorkbenchFixtureUrl, op },
      );
      expect(result.exit, result.out).toEqual({ code: 0, signal: null });
      // The terminal echoes the typed line, as Node's PTY does (ADR-0619;
      // terminal-tty/review/fs-stdio: `ready\r\none\r\nanswer=one` for every op).
      expect(result.out.replaceAll('\r\n', '\n').trim()).toBe('ready\none\nanswer=one');
    } finally {
      await closeOwner(page);
    }
  });
}

// On an open pipe Node may refill after a pause inside data. Early bytes can
// reach either process, never both. Workbench gives the paused pipe to the leaf.
test('paused stdin hands bytes to one inherited reader', async ({ page }) => {
  test.setTimeout(120_000);
  const source = readFileSync(new URL('./fixtures/stdin-ownership.cjs', import.meta.url), 'utf8');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-stdin-inherit',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'stdio-fd',
      templateId: 'browser-unit:stdio-fd',
      files: { '/package.json': '{"name":"stdio-fd","private":true}', '/ownership.cjs': source },
      firstMaterialization: { kind: 'install' },
      entryPath: '/ownership.cjs',
    },
  });
  try {
    const result = await execLine(page, 'node ownership.cjs');
    const expected = [];
    for (const launch of ['sync', 'async']) {
      for (const pause of ['before', 'inside', 'data-tick']) {
        for (const writer of ['data', 'eof']) {
          const prefix = pause === 'before' ? '' : 'middle=P ';
          expected.push(
            `${launch} ${pause} ${writer} ${prefix}paused leaf=abc code=0 buffered=0 exit=0`,
          );
        }
      }
    }
    expect(result.exit, result.out).toBe(0);
    expect(result.out.trim().split('\n')).toEqual(expected);
  } finally {
    await closeOwner(page);
  }
});
