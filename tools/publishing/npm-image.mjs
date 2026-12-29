import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';

export const npmSource = 'tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz';
export const npmAsset = 'npm-11.21.3.bin';

const TABLE = fileURLToPath(
  new URL('../../packages/runtime-js/src/module-loader/analysis-table-text.ts', import.meta.url),
);

/** The exports of this tree's TypeScript module at `path`, bundled for Node. */
export function bundledModule(path) {
  const { outputFiles } = buildSync({
    entryPoints: [path],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    write: false,
    logLevel: 'error',
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(
    module,
    module.exports,
    createRequire(path),
  );
  return module.exports;
}

/**
 * npm refuses a required package whose `os` does not name this system; rifty's own is in no list.
 * rifty's npm asks as Linux (`npm-client/src/ideal-tree.ts`), the image's too: `cpu` and
 * `process.platform` stay, a native package still stops at its `cpu`, its script or its `require`.
 */
export const npmEdit = {
  file: 'node_modules/@npmcli/arborist/lib/arborist/build-ideal-tree.js',
  from: 'checkPlatform(node.package, this.options.force)',
  to: "checkPlatform(node.package, this.options.force, { os: 'linux', libc: 'glibc' })",
};

export function editNpm(name, data) {
  if (name !== npmEdit.file) return data;
  const parts = data.toString().split(npmEdit.from);
  assert.equal(parts.length, 2, `npm image: \`${npmEdit.from}\` is not once in ${name}`);
  return Buffer.from(parts.join(npmEdit.to));
}

let built;

// An index of [absolute path, mode, length or link target], the loader's analysis table of its
// files (ADR-0684), then contiguous file bytes. The Worker verifies the decoded bytes (both
// lines included); ADR-0391 pins the shipped gzip separately. Re-pin both: `pnpm npm-image:pin`.
export function buildNpmImage() {
  built ??= buildImage();
  return built;
}

function buildImage() {
  const input = readFileSync(new URL(`../../${npmSource}`, import.meta.url));
  assert.equal(
    createHash('sha512').update(input).digest('base64'),
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
  );
  const dir = mkdtempSync(join(tmpdir(), 'rifty-npm-image-'));
  const root = '/usr/local/lib/node_modules/npm';
  const index = [];
  const files = [];
  const sources = [];
  try {
    execFileSync('tar', ['-xzpf', '-', '-C', dir], { input });
    const source = join(dir, 'package');
    for (const name of readdirSync(source, { recursive: true })
      .map((n) => n.replaceAll('\\', '/'))
      .sort()) {
      const file = join(source, name);
      const stat = statSync(file);
      if (stat.isDirectory()) continue;
      const data = editNpm(name, readFileSync(file));
      index.push([`${root}/${name}`, stat.mode & 0o777, data.length]);
      files.push(data);
      sources.push([`${root}/${name}`, new Uint8Array(data)]);
      // A global npm install links both the CLI and its bundled dependencies.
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
    // This tree's `analysisTableText` (ADR-0684): the loader code the same build ships.
    assert(
      index.some(([path]) => path === `${root}/${npmEdit.file}`),
      `npm image: no ${npmEdit.file}`,
    );
    const table = bundledModule(TABLE).analysisTableText(sources);
    return gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify(index)}\n${table}\n`), ...files]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
