import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { gzipSync } from 'node:zlib';

export const npmSource = 'tools/node-parity-runner/fixtures/npm/npm-11.21.3.tgz';
export const npmAsset = 'npm-11.21.3.bin';

// An index of [absolute path, mode, length or link target], then contiguous file bytes.
// Pin the uncompressed image in the Worker so compressors needn't produce identical streams.
export function buildNpmImage() {
  const input = readFileSync(new URL(`../../${npmSource}`, import.meta.url));
  assert.equal(
    createHash('sha512').update(input).digest('base64'),
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
  );
  const dir = mkdtempSync(join(tmpdir(), 'rifty-npm-image-'));
  const root = '/usr/local/lib/node_modules/npm';
  const index = [];
  const files = [];
  try {
    execFileSync('tar', ['-xzpf', '-', '-C', dir], { input });
    const source = join(dir, 'package');
    for (const name of readdirSync(source, { recursive: true })
      .map((n) => n.replaceAll('\\', '/'))
      .sort()) {
      const file = join(source, name);
      const stat = statSync(file);
      if (stat.isDirectory()) continue;
      const data = readFileSync(file);
      index.push([`${root}/${name}`, stat.mode & 0o777, data.length]);
      files.push(data);
      // Node's distribution links both the CLI and its bundled dependencies.
      if (!/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)?package\.json$/.test(name)) continue;
      const pkg = JSON.parse(data.toString());
      const bins = typeof pkg.bin === 'string' ? { [posix.basename(pkg.name)]: pkg.bin } : pkg.bin;
      const binDir = name === 'package.json' ? '/usr/local/bin' : `${root}/node_modules/.bin`;
      for (const [bin, target] of Object.entries(bins ?? {})) {
        index.push([
          `${binDir}/${bin}`,
          0o777,
          posix.relative(binDir, posix.join(root, posix.dirname(name), target)),
        ]);
      }
    }
    return gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify(index)}\n`), ...files]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
