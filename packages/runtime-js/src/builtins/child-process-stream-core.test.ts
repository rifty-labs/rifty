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
