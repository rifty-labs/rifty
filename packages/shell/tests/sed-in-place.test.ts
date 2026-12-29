import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const live =
  process.platform === 'linux' &&
  spawnSync('/usr/bin/sed', ['--version']).stdout?.includes('GNU sed');
const env = { LC_ALL: 'C.UTF-8', PATH: '/usr/bin:/bin' };

describe.runIf(live)('sed in place against GNU sed', () => {
  it.each([
    "-i 's/a/b/' f",
    "-i.bck 's/^var /self./' es.js && rm -rf es.js.bck",
    "-i.bak -e '1s/a/A/' -e '$s/b/B/' f g",
    "-ni.old '1p;$p' f g",
    "-i -s '1,2d' g f",
    "-i -E 's/a+/X/g' f",
    "-Ei.ext 's/a+/X/g' f",
    "-iE 's/a+/X/g' f",
    "-i.bak 's/a/b/' f missing g",
    "-i 's/a/b/' f dir g",
    "-i.bak 's/a/b/' gone f",
    "-i.bak 's/a/b/' link",
    "--in-place 's/a/b/' link",
    "--in-place= 's/a/b/' f",
    "--in-place=.bak 's/a/b/' g",
    "-i'copy-*-*' p f",
    "-i'dir/*.orig' p f g",
    "-i'*' 's/a/b/' f",
    "-i'' 's/a/b/' ro",
    "-i '' 's/a/b/' f",
    "-i.bak 's/a/b/' binary",
    "-i.bak 's/a/b/' g f",
    '-i.bak p empty',
    '-i.bak p f f',
    '-i s/a/b/ -',
    '-i s/a/b/',
    '-i s/a/b/ f/',
    "-i.bak '1q' g f",
    "-i.bak '1q7' missing f g",
    "-i.bak 's//b/' f",
    "-i.bak -e 's/a/b/' -e 's/f/' f",
    "-i.bak 's/a/b/' blocked",
    "-i'no-parent/*' p f",
    "-i.bak 's/a/b/' dir/link",
  ])('sed %s', async (args) => {
    const dir = mkdtempSync(join(tmpdir(), 'sed-'));
    try {
      const fs = linkView(new MemoryFsSync());
      fs.mkdirSync(dir, { recursive: true });
      for (const name of ['dir', 'blocked.bak']) {
        mkdirSync(join(dir, name));
        chmodSync(join(dir, name), 0o755);
        fs.mkdirSync(join(dir, name), { mode: 0o755 });
      }
      for (const [name, bytes] of Object.entries({
        'es.js': Buffer.from('var foo = 42;\n'),
        f: Buffer.from('aa\na\nb\n'),
        g: Buffer.from('a\nb'),
        ro: Buffer.from('a'),
        blocked: Buffer.from('a'),
        empty: Buffer.alloc(0),
        'f.bak': Buffer.from('old'),
        binary: Buffer.from([0xff, 97, 13, 10, 0, 0xc3, 97, 13, 10, 0x80]),
      })) {
        const path = join(dir, name);
        const mode = name === 'ro' ? 0o444 : 0o751;
        writeFileSync(path, bytes);
        chmodSync(path, mode);
        fs.writeFileSync(path, bytes, mode);
      }
      for (const [name, target] of Object.entries({
        link: 'f',
        'dir/link': '../f',
        gone: 'nope',
        'g.bak': 'ro',
      })) {
        symlinkSync(target, join(dir, name));
        fs.symlinkSync(target, join(dir, name));
      }
      const line = `sed ${args}`;
      const ran = spawnSync(
        '/bin/bash',
        ['-c', `sed() { (exec -a sed /usr/bin/sed "$@"); }\n${line}`],
        { env, cwd: dir, encoding: 'utf8' },
      );
      const result = await new Shell({ cwd: dir, env, fileSystem: fs }).run(line);
      expect(result).toMatchObject({
        exitCode: ran.status,
        stdout: ran.stdout,
        stderr: ran.stderr,
      });
      function compare(path: string) {
        const stat = lstatSync(path);
        const actual = fs.lstatSync(path);
        expect(actual.mode, path).toBe(stat.mode & 0o7777);
        if (stat.isDirectory()) {
          const names = readdirSync(path).sort();
          expect(
            fs
              .readdirSync(path)
              .map((e) => e.name)
              .sort(),
            path,
          ).toEqual(names);
          for (const name of names) compare(join(path, name));
        } else if (stat.isSymbolicLink())
          expect(fs.readlinkSync(path), path).toBe(readlinkSync(path));
        else {
          expect(actual.isFile, path).toBe(true);
          expect(Buffer.from(fs.readFileBytesSync(path)), path).toEqual(readFileSync(path));
        }
      }
      for (const name of readdirSync(dir)) compare(join(dir, name));
      expect(
        fs
          .readdirSync(dir)
          .map((e) => e.name)
          .sort(),
      ).toEqual(readdirSync(dir).sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
