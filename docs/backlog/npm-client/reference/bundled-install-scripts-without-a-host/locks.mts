// pnpm exec tsx locks.mts: what the lock files and tarballs of this repository bundle, and which of it has an install
// script.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '../../../../..');
const files = execFileSync('git', ['ls-files', '-z'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 1 << 26,
}).split('\0');
const read = (path: string) => readFileSync(resolve(root, path));

let [locks, bundled, scripted] = [0, 0, 0];
for (const path of files.filter((name) => name.endsWith('package-lock.json'))) {
  locks++;
  const { packages = {} } = JSON.parse(read(path).toString());
  for (const entry of Object.values<Record<string, unknown>>(packages)) {
    if (!entry.inBundle) continue;
    bundled++;
    if (entry.hasInstallScript) scripted++;
  }
}
console.log(
  `${locks} package-lock.json: ${bundled} entries with inBundle, ${scripted} of them with hasInstallScript`,
);

/** The regular files of a tarball; a long name comes before its file, in a pax header or a GNU one. */
function* members(tar: Buffer): Generator<[string, Buffer]> {
  let long: string | undefined;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const text = (start: number, size: number) =>
      tar.toString('utf8', at + start, at + start + size).split('\0')[0]!;
    const size = Number.parseInt(text(124, 12), 8) || 0;
    const body = tar.subarray(at + 512, at + 512 + size);
    const type = text(156, 1);
    if (type === 'x') long = /\d+ path=(.*)\n/.exec(body.toString())?.[1];
    else if (type === 'L') long = body.toString().split('\0')[0];
    else {
      const prefix = text(257, 5) === 'ustar' ? text(345, 155) : '';
      if (type === '' || type === '0')
        yield [long ?? (prefix ? `${prefix}/` : '') + text(0, 100), body];
      long = undefined;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

let [tarballs, carried, withScript] = [0, 0, 0];
const carriers: string[] = [];
for (const path of files.filter((name) => name.endsWith('.tgz'))) {
  tarballs++;
  let own = 0;
  for (const [name, body] of members(gunzipSync(read(path)))) {
    if (/^[^/]+\/node_modules\/.*binding\.gyp$/.test(name)) withScript++;
    if (!/^[^/]+\/(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(name)) continue;
    own++;
    const { scripts = {} } = JSON.parse(body.toString());
    if (scripts.preinstall || scripts.install || scripts.postinstall) withScript++;
  }
  carried += own;
  if (own > 0) carriers.push(`${path.split('/').at(-1)} ${own}`);
}
console.log(
  `${tarballs} .tgz: ${carriers.length} carry packages in node_modules (${carried}), ${withScript} of these with preinstall, install, postinstall or binding.gyp`,
);
console.log(`  ${carriers.join(', ')}`);
