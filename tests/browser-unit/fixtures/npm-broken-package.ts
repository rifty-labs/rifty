import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, extractNpm } from './npm-express/oracle.ts';

/** A `package.json` an editor saved half-way, then whole. */
export const saves = ['{ "scripts": {', '{ "scripts": { "hi": "echo said hi" } }\n'];
export const files = { 'a.js': 'console.log("ran");\n', 'b.json': '{ "a": 1, }' };
export const commands = [
  'npm --no-color --no-progress run hi',
  'npm --no-color --no-progress install',
  'node a.js',
  'node b.json',
];

export interface Said {
  readonly exit: number | null;
  readonly said: readonly string[];
}

/**
 * What a command says of the file or of its own: no log path, frames or source header, nor the brace of
 * an error's fields: behind its last frame in Node, behind the message where rifty drops its own frames.
 */
export function said(exit: number | null, output: string, cwd: string): Said {
  const lines = output.replaceAll('\r', '').replaceAll(cwd, '<cwd>').split('\n');
  const own = /^(?:npm error (?!A complete log)|\w*Error: |ran$|said hi$)/;
  const told = lines.filter((line) => own.test(line));
  return { exit, said: told.map((line) => line.replace(/^(\w*Error: .*) \{$/, '$1')) };
}

/** Node 24.16.0 and npm 11.21.3: each save, then every command. */
export function brokenPackageOracle(): Said[] {
  const dir = mkdtempSync(join(tmpdir(), 'npm-broken-package-'));
  try {
    extractNpm(dir);
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    for (const [path, text] of Object.entries(files)) writeFileSync(join(cwd, path), text);
    return saves.flatMap((text) => {
      writeFileSync(join(cwd, 'package.json'), text);
      return commands.map((line) => {
        const [name, ...args] = line.split(' ');
        const ran = spawnSync(process.execPath, name === 'npm' ? [cli, ...args] : args, {
          cwd,
          env: { HOME: dir, PATH: '/usr/bin:/bin', npm_config_update_notifier: 'false' },
          encoding: 'utf8',
          timeout: 30_000,
        });
        return said(ran.status, ran.stdout + ran.stderr, cwd);
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
