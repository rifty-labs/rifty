// Records what GNU find takes an entry for that its own `-exec` replaced before the visit: the first
// file visited (`d/p` or `d/q`) puts something else in the place of the other. Rows: was, became,
// what follows `-exec`, lines printed for the other. A directory that is gone is left out: declared
// in docs/public/compat/shell.md. On Linux: `node replaced.mjs > replaced.json`, `biome format`.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** kind → makes it: a file, a directory with a file in it, an empty one, a link to a directory, nothing. */
export const MAKE = {
  f: (on, path) => on.writeFileSync(path, new Uint8Array(3)),
  d: (on, path) => {
    on.mkdirSync(path);
    on.writeFileSync(`${path}/in`, new Uint8Array(3));
  },
  e: (on, path) => on.mkdirSync(path),
  l: (on, path) => on.symlinkSync('../to', path),
  n: () => {},
};
/** `find d -mindepth 1 -exec` this: `visited` is the first path it ran for. */
export function replace(on, root, visited, became) {
  const other = visited.startsWith('d/p') ? 'd/q' : 'd/p';
  on.renameSync(`${root}/${other}`, `${root}/aside`);
  MAKE[became](on, `${root}/${other}`);
  return other;
}
const TESTS = ['', '-size -9', '-empty', '-prune'].flatMap((first) =>
  ['', '-type f', '-type d', '-type l'].flatMap((type) =>
    ['', '-depth'].map((depth) => [first, type, depth, '-print'].filter(Boolean).join(' ')),
  ),
);

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 2) {
    const [became, visited] = process.argv.slice(2);
    if (!fs.existsSync('other')) fs.writeFileSync('other', replace(fs, '.', visited, became));
    process.exit(0);
  }
  const top = fs.mkdtempSync(join(tmpdir(), 'find-replaced-'));
  const rows = [];
  for (const was of ['f', 'd', 'l'])
    for (const became of Object.keys(MAKE)) {
      if (was === became || was + became === 'dn') continue;
      for (const rest of TESTS) {
        const cwd = join(top, String(rows.length));
        fs.mkdirSync(join(cwd, 'd'), { recursive: true });
        fs.mkdirSync(join(cwd, 'to'));
        for (const name of ['d/p', 'd/q']) MAKE[was](fs, join(cwd, name));
        const program = [process.execPath, new URL(import.meta.url).pathname, became, '{}', ';'];
        const args = ['d', '-mindepth', '1', '-exec', ...program, ...rest.split(' ')];
        const r = spawnSync('/usr/bin/find', args, {
          cwd,
          env: { LC_ALL: 'C.UTF-8' },
          encoding: 'utf8',
        });
        if (r.error) throw r.error;
        const other = fs.readFileSync(join(cwd, 'other'), 'utf8');
        const about = (text) =>
          text
            .replaceAll(/[‘’]/g, "'")
            .split('\n')
            .filter((line) => line.includes(other))
            .map((line) => line.replaceAll(other, 'OTHER').replace(/^.*?find: /, 'find: '));
        rows.push([was, became, rest, [...about(r.stdout), ...about(r.stderr)]]);
      }
    }
  process.stdout.write(`[\n${rows.map((row) => `  ${JSON.stringify(row)}`).join(',\n')}\n]\n`);
  fs.rmSync(top, { recursive: true });
}
