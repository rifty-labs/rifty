import type { FsSync } from '@riftydev/vfs';
import { shadowSha256 } from '../internal/sync-sha256.ts';

// SHA-256 of package/install.js through the last fingerprinted release.
const installers = [
  '97427508f98287d50b8001d36954fa547cdf73705d699c85de9f87c1c5ca909f',
  '7591ca18fd0c82508fd14175c90354ff3728be090c97fd7ef4997b9c99459149',
  '417cbbaf3ea9cb878011832b70eeaa00ce49419a0589cbbf4b65d258c4d7c1dd',
  '10f6fa3644d8d23d066ff67b0ae449074e75884503546a9fedb667f1dcb9ade2',
  '37fdf9e431a9c2419fe7e939fcd5c8c941b17b00a33a7e452781118d788de918',
  '612294e278914443bdcf81cb17f54afec34dbdd2ebd999a6ee187912320cc315',
];

// Preserve installed companions and custom launchers. The upstream launcher embeds its version.
const launchers = [
  'c799a6bc2bf7d18b343b862b7f3f55e65353f54438c1f8207bc2d5081d70fda0',
  '858f6ecf0cc07743b1b9ec9af5b5fe2c1053441a1da295fc9a4a289172e05bcc',
  '4e7674842ad101ca481f3b96335aa901d17a12ce1c31a2ba20995d37a048109b',
  '5d8cacf10b726ede5dc6ed9b4eef8ab46476750cbce929473db04b55eaca2262',
];

// First release of each source combination: minor, patch, installer, normalized lib/main.js.
const releases = [
  [21, 5, 0, 'f1be81c5a020359b15fd43166332b139d8b469c34391bb75021c12964a0d5f97'],
  [22, 0, 1, '67573398c098ad6524ac1cf71c52c969f383c7407dbae91b9321f6d4f7b29140'],
  [23, 1, 1, '850a1435fad51405c3514ca00e0b456544e4742ea402a1cadd0940cf981bcb12'],
  [24, 1, 2, '4893748a16e027e58939d1f2cda1092e0b3df637c763b04c7a0452d64cb2c5eb'],
  [25, 0, 2, '34b7d4bb22384521d90b962a038bdc5c866b9d7c3660738784e99c7ae4d254ce'],
  [25, 2, 2, '02fbb2e7c73f38efa89a76c7a32fd1eea28f21a64a511a8ba5b24cb98beb5266'],
  [25, 4, 2, '51c382246ac2bb12be514b4275c56bc71d26c10c9289ae44cdbf4e2a983a155a'],
  [25, 6, 3, '16daa1753df7e49bf94eac6ba80a9a7adc22b5abed835c710c1f097924a0b441'],
  [25, 7, 3, '3d83ab261e6672339b801107f3e7bda24ff50205ccbd5ef3377236a1a4ae120a'],
  [27, 4, 3, '38b4c85831875d9b1e906434b8edc833ae9dbfcec4ea520d129ef477900e28e0'],
  [27, 5, 3, 'f37af80a2321e01844fd256550821d26d17f9229b976082d55e7945b515d2eef'],
  [28, 0, 4, 'f37af80a2321e01844fd256550821d26d17f9229b976082d55e7945b515d2eef'],
  [28, 1, 5, 'f37af80a2321e01844fd256550821d26d17f9229b976082d55e7945b515d2eef'],
  [28, 2, 5, '9fa961b011910ab36d6e47da7f146de9e7b62d29820ee4530c61dd5bd1711040'],
] as const;

function release(version: string) {
  const match = /^0\.(2[1-8])\.(0|[1-9]\d*)$/.exec(version);
  if (!match) return;
  const minor = Number(match[1]);
  const patch = Number(match[2]);
  const [lastMinor, lastPatch] = releases.at(-1)!;
  if (minor > lastMinor || (minor === lastMinor && patch > lastPatch)) return 'newer';
  for (let i = releases.length - 1; i >= 0; i--) {
    const row = releases[i]!;
    if (minor > row[0] || (minor === row[0] && patch >= row[1])) return row;
  }
}

export function esbuildEntry(
  path: string,
  bytes: Uint8Array,
  version: string,
  fs: FsSync,
  dir: string,
) {
  if (!version || (path !== 'lib/main.js' && path !== 'bin/esbuild')) return false;
  const row = release(version);
  if (row === 'newer') {
    // A new patch must work before fingerprinting. Preserve upstream's persisted override
    // and the npm-client companion, which has lib/main.cjs instead of lib/main.js.
    const api = `${dir}/lib/main.js`;
    if (path !== 'lib/main.js' && !fs.statSyncOrNull(api)?.isFile) return false;
    const library = path === 'lib/main.js' ? bytes : fs.readFileBytesSync(api);
    return !new TextDecoder().decode(library).startsWith('var ESBUILD_BINARY_PATH = "');
  }
  const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  if (source.includes('@version')) return false;
  const digest = shadowSha256(source.replaceAll(version, '@version'));
  // Known sources outside the interval still get the catalogue's range diagnostic.
  if (!row)
    return path === 'lib/main.js'
      ? releases.some((r) => r[3] === digest)
      : launchers.includes(digest);
  return digest === (path === 'lib/main.js' ? row[3] : launchers[Math.min(row[2], 3)]);
}

function esbuildPackage(fs: FsSync, dir: string) {
  try {
    const pkg = JSON.parse(new TextDecoder().decode(fs.readFileBytesSync(`${dir}/package.json`)));
    if (
      pkg?.name === 'esbuild' &&
      pkg.scripts?.postinstall === 'node install.js' &&
      typeof pkg.version === 'string'
    ) {
      const version: string = pkg.version;
      const row = release(version);
      if (row) return { version, installer: row === 'newer' ? undefined : installers[row[2]] };
    }
  } catch {
    // An unreadable hint leaves resolution and diagnostics to Node.
  }
}

export function browserTwinLauncher(fs: FsSync, path: string) {
  const suffix = '/bin/esbuild';
  if (!path.endsWith(suffix)) return;
  const pkg = esbuildPackage(fs, path.slice(0, -suffix.length));
  if (pkg) return { name: 'esbuild', version: pkg.version };
}

export function esbuildInstallMain(fs: FsSync, id: string, dir: string | null) {
  if (!dir || id !== `${dir}/install.js`) return;
  const pkg = esbuildPackage(fs, dir);
  if (!pkg || (pkg.installer && shadowSha256(fs.readFileBytesSync(id)) !== pkg.installer)) return;
  const bin = `${dir}/bin/esbuild`;
  if (
    !fs.statSyncOrNull(bin)?.isFile ||
    fs.realpathSync(bin) !== bin ||
    !esbuildEntry('bin/esbuild', fs.readFileBytesSync(bin), pkg.version, fs, dir)
  )
    return;
  return checkVersion;
}

// npm links bin/esbuild before postinstall. Start that program through normal child dispatch.
const checkVersion = `
const version = require('./package.json').version;
const cli = require('node:path').join(__dirname, 'bin/esbuild');
const child = require('node:child_process').spawn(process.execPath, [cli, '--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
let out = '', err = '';
child.stdout.on('data', chunk => out += chunk);
child.stderr.on('data', chunk => err += chunk);
child.on('error', error => err += error.message);
child.on('close', code => {
  if (code !== 0 || out.trim() !== version) {
    console.error('esbuild@' + version + ': expected esbuild-wasm@' + version + ' --version, got ' + JSON.stringify(out.trim()) + ' (exit ' + code + ') ' + err);
    process.exitCode = 1;
  }
});
`;
