import { afterEach, expect, it } from 'vitest';
import { spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { writeFileSync } from './fs.ts';
import { loadBuiltin } from './index.ts';
import '../module-loader/loader.ts';

afterEach(() => resetSyncMirror());

it('each same-realm loader owns both stream modules, stdio and HWM state', async () => {
  writeFileSync('/dep.cjs', "module.exports = require('stream')");
  writeFileSync(
    '/owner.cjs',
    `
    const s = require('node:stream');
    const p = require('process');
    const local = require('module').createRequire('/entry.cjs');
    const result = [
      s === require('stream'), s.promises === require('stream/promises'),
      s.promises === require('node:stream/promises'), local('./dep.cjs') === s,
      p.stdin instanceof s.Readable, p.stdout instanceof s.Writable, p.stderr instanceof s.Writable,
      s.getDefaultHighWaterMark(false), s.getDefaultHighWaterMark(true), s.owner || null
    ];
    s.owner = p.argv[2];
    s.setDefaultHighWaterMark(false, +s.owner);
    s.setDefaultHighWaterMark(true, 31);
    const { nextTick } = p;
    nextTick(() => {
      const after = local('node:stream');
      p.stdout.write(JSON.stringify([...result, after.owner, after.getDefaultHighWaterMark(false), after.getDefaultHighWaterMark(true)]));
    });
  `,
  );
  const run = async (id: string) => {
    const child = spawn('node', ['/owner.cjs', id]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise((resolve) => child.once('close', resolve));
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(stdout)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      65536,
      16,
      null,
      id,
      +id,
      31,
    ]);
  };
  await Promise.all([run('17503'), run('18371')]);
  const root = loadBuiltin('stream') as unknown as typeof import('node:stream') & {
    owner?: string;
  };
  expect([
    root.getDefaultHighWaterMark(false),
    root.getDefaultHighWaterMark(true),
    root.owner,
  ]).toEqual([65536, 16, undefined]);
});

it('refuses reverse writes without wedging stream teardown or losing child output', async () => {
  writeFileSync('/output.cjs', 'process.stdout.write("ok");process.stderr.write("diagnostic");');
  const child = spawn('node', ['/output.cjs']);
  const closed = new Promise((resolve) => child.once('close', resolve));
  const output = [child.stdout, child.stderr].map((pipe) => {
    const stream = pipe as unknown as import('node:stream').Duplex;
    const text: string[] = [];
    stream.on('data', (chunk) => text.push(String(chunk)));
    const refusal = expect.objectContaining({ feature: 'child_process.output.reverseWrite' });
    expect(() => stream.write('x')).toThrow(refusal);
    expect(() => stream.write('y')).toThrow(refusal);
    expect(() => stream.end('z')).toThrow(refusal);
    return text;
  });
  expect(await closed).toBe(0);
  expect(output).toEqual([['ok'], ['diagnostic']]);
});

it('restores fs constructors and factories along with the previous process core', async () => {
  const { installRootStreams } = await import('./process-streams.ts');
  const { NodeProcess, riftyProcess } = await import('./process.ts');
  const fs = loadBuiltin('fs') as unknown as typeof import('node:fs');
  const stream = loadBuiltin('stream');
  const initial = [fs.ReadStream, fs.WriteStream, fs.createReadStream, fs.createWriteStream];
  try {
    installRootStreams(new NodeProcess());
    expect(fs.ReadStream).toBe(initial[0]);
    expect(loadBuiltin('stream')).toBe(stream);
  } finally {
    installRootStreams(riftyProcess);
  }
  expect(loadBuiltin('stream')).toBe(stream);
  expect([fs.ReadStream, fs.WriteStream, fs.createReadStream, fs.createWriteStream]).toEqual(
    initial,
  );
});

it('same-realm stream consumers see the process version used by undici', async () => {
  writeFileSync(
    '/version.cjs',
    `
 const {finished}=require('stream/promises');
 const stream=new ReadableStream({start(c){c.close()}});
 return finished(stream).then(()=>console.log(process.version === 'v'+process.versions.node));
 `,
  );
  const child = spawn('node', ['/version.cjs']);
  let stdout = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  await new Promise((resolve) => child.once('close', resolve));
  expect(stdout).toBe('true\n');
});
