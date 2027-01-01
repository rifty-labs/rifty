/**
 * One program, run by rifty over the Workbench's installed tree and by Node 24.16.0 over a tree of the same
 * shape (the record a regular file with the same bytes): copies `node_modules` four ways and the record
 * alone, then prints what each copy holds against the source.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** `node copy.cjs <base> <into>`: `<into>` `''` copies to `<base>/<way>`, else to `<base>/<way>/<into>`. */
export const COPY = `
const fs = require('fs');
const path = require('path');
const [, , base, into, check] = process.argv;
const here = process.cwd();
const shown = (target) => target.split(here).join('<cwd>').split(base).join('<base>');
const walk = (dir, prefix = '') =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    const at = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) return [name + ' -> ' + shown(fs.readlinkSync(at))];
    return entry.isDirectory() ? [name + '/', ...walk(at, name + '/')] : [name];
  }).sort();
const source = walk('node_modules');
const record = fs.readFileSync('node_modules/.rifty-install-stamp.json');
const held = (dir) => {
  if (!fs.existsSync(dir)) return 'absent';
  const got = walk(dir);
  const at = path.join(dir, '.rifty-install-stamp.json');
  return {
    missing: source.filter((name) => !got.includes(name)),
    extra: got.filter((name) => !source.includes(name)),
    record: fs.existsSync(at) ? fs.readFileSync(at).equals(record) : 'absent',
  };
};
if (check) {
  console.log(JSON.stringify(held(check)));
} else {
  const to = (way) => path.join(base, way, into);
  const failure = (error) => ({ code: error.code, syscall: error.syscall });
  const out = {};
  try {
    fs.cpSync('node_modules', to('sync'), { recursive: true });
    out.cpSync = 'ok';
  } catch (error) {
    out.cpSync = failure(error);
  }
  out.cpSyncCopy = held(to('sync'));
  try {
    fs.copyFileSync('node_modules/.rifty-install-stamp.json', path.join(base, 'record.json'));
    out.copyFileSync = fs.readFileSync(path.join(base, 'record.json')).equals(record);
  } catch (error) {
    out.copyFileSync = failure(error);
  }
  fs.cp('node_modules', to('callback'), { recursive: true }, (error) => {
    out.cp = error ? failure(error) : 'ok';
    out.cpCopy = held(to('callback'));
    fs.promises
      .cp('node_modules', to('promise'), { recursive: true })
      .then(() => 'ok', failure)
      .then((result) => {
        out.promisesCp = result;
        out.promisesCpCopy = held(to('promise'));
        console.log(JSON.stringify(out));
      });
  });
}
`;

/** `[name, kind, link target]` of every entry below `node_modules`, and the record's text. */
export const SHAPE = `
const fs = require('fs');
const path = require('path');
const walk = (dir, prefix = '') =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    const at = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) return [[name, 'link', fs.readlinkSync(at)]];
    return entry.isDirectory() ? [[name, 'dir'], ...walk(at, name + '/')] : [[name, 'file']];
  });
console.log(JSON.stringify({
  entries: walk('node_modules'),
  record: fs.readFileSync('node_modules/.rifty-install-stamp.json', 'utf8'),
}));
`;

export interface Shape {
  readonly entries: readonly (readonly [string, 'dir' | 'file' | 'link', string?])[];
  readonly record: string;
}

export interface Copies {
  readonly program: unknown;
  readonly shell: { readonly exit: number; readonly held: unknown };
}

/** What Node 24.16.0 and GNU cp give over a tree of `shape`. */
export function nodeCopies(shape: Shape, into: string): Copies {
  const project = mkdtempSync(join(tmpdir(), 'copy-node-modules-'));
  try {
    return copiesIn(project, shape, into);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

function copiesIn(project: string, shape: Shape, into: string): Copies {
  const base = join(project, 'copies');
  mkdirSync(join(project, 'node_modules'));
  mkdirSync(base);
  for (const [name, kind, target] of shape.entries) {
    const at = join(project, 'node_modules', name);
    if (kind === 'dir') mkdirSync(at, { recursive: true });
    else {
      mkdirSync(dirname(at), { recursive: true });
      if (kind === 'link') symlinkSync(target!, at);
      else writeFileSync(at, name === '.rifty-install-stamp.json' ? shape.record : name);
    }
  }
  writeFileSync(join(project, 'copy.cjs'), COPY);
  const node = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ['copy.cjs', ...args], { cwd: project, encoding: 'utf8' }),
    );
  const program = node(base, into);
  const target = join(base, 'shell', into);
  mkdirSync(dirname(target), { recursive: true });
  const cp = spawnSync('cp', ['-r', 'node_modules', target], { cwd: project });
  return { program, shell: { exit: cp.status ?? -1, held: node(base, '', target) } };
}
