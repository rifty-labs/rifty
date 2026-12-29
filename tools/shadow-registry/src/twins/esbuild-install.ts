import type { FsSync } from '@riftydev/vfs';
import { shadowSha256 } from '../internal/sync-sha256.ts';

// SHA-256 of install.js and of bin/esbuild, their own version replaced, through the last fingerprinted release.
const sources = [
  [
    'c7d744b59d7e9a7fcf85413ebd521e69f3470a4b3276e7def4eb5322aca0a88b',
    'c6c164e292cc8a53defbbecafe680467d4c32bde7f61d4d7a9754404856c746b',
  ],
  [
    '2a27eeb9a09ad1e35b8737d0289803a97c51d7d052058b5f6de2d5f5c6fca1b6',
    '2b6fe3f466ebf3b994e60d776db0369c2ef70c550c26ef8362af10c78782a4ba',
  ],
  [
    '18f7ff75bb18580d3c63fcecee46b6d8c3872f01a46a86c2cddb87303378d281',
    '2b6fe3f466ebf3b994e60d776db0369c2ef70c550c26ef8362af10c78782a4ba',
  ],
  [
    'a061231445c23fe8ed9f1f102a639adc796982541b3cc5976beb7544dca24a77',
    '795ebb4787014ff37c141832e81a6b81424a5eae9cfeaa3a71287dc14c993aff',
  ],
  [
    '97427508f98287d50b8001d36954fa547cdf73705d699c85de9f87c1c5ca909f',
    'c799a6bc2bf7d18b343b862b7f3f55e65353f54438c1f8207bc2d5081d70fda0',
  ],
  [
    '7591ca18fd0c82508fd14175c90354ff3728be090c97fd7ef4997b9c99459149',
    '858f6ecf0cc07743b1b9ec9af5b5fe2c1053441a1da295fc9a4a289172e05bcc',
  ],
  [
    '417cbbaf3ea9cb878011832b70eeaa00ce49419a0589cbbf4b65d258c4d7c1dd',
    '4e7674842ad101ca481f3b96335aa901d17a12ce1c31a2ba20995d37a048109b',
  ],
  [
    '10f6fa3644d8d23d066ff67b0ae449074e75884503546a9fedb667f1dcb9ade2',
    '5d8cacf10b726ede5dc6ed9b4eef8ab46476750cbce929473db04b55eaca2262',
  ],
  [
    '37fdf9e431a9c2419fe7e939fcd5c8c941b17b00a33a7e452781118d788de918',
    '5d8cacf10b726ede5dc6ed9b4eef8ab46476750cbce929473db04b55eaca2262',
  ],
  [
    '612294e278914443bdcf81cb17f54afec34dbdd2ebd999a6ee187912320cc315',
    '5d8cacf10b726ede5dc6ed9b4eef8ab46476750cbce929473db04b55eaca2262',
  ],
] as const;

// First release of each combination: minor, patch, source, normalized lib/main.js.
const releases = [
  [17, 0, 0, 'e8936838ff0095ea3a2475a6887a40591fece52d23cff9f5abb45a9e3fcfe9d4'],
  [17, 1, 0, '22077990b6cb68798066528d999fdfe743aeff771de9e58fe031671b6d76ab65'],
  [17, 2, 0, 'bc118056f1e83afe57ae052178b36f29e44316709ef989a0587ffad9573d5171'],
  [17, 6, 1, '416db7ad3a748065e5c33d9e2634360984daf9d8bd34f1270d152c4d9f6a824a'],
  [17, 11, 2, '416db7ad3a748065e5c33d9e2634360984daf9d8bd34f1270d152c4d9f6a824a'],
  [18, 0, 2, '00b8e2490fc37197ded05915dc99c7a27565054149858b642f3593097128a302'],
  [18, 7, 2, 'a1231c4482524eb0af8a9a66e775f2d8e67b78138f1b5a69f9160d299053db1c'],
  [18, 13, 2, '8063bd1c699914b86c99f4456d919406a811be721a29e5219548c0f8d2947648'],
  [18, 15, 2, '4fa9afc5cc52641d55eb86349d0b3e7936b462ab443a73dda1067c93dd389b02'],
  [18, 19, 2, '0fb64524892473348bd76af114cba767f42ee038abfa6b112bdd6ee40d04bf25'],
  [19, 1, 2, 'ab5b9f216aab923ca4cdce0259e115676bc0e2243b8addd41ccdd440d096a451'],
  [19, 3, 2, 'ce5da5da3ff200029c5779e81d044038327aa79da66c27efd0381339ca3f2d08'],
  [19, 6, 2, '2b0ade699412520a96c259b3fc6f2723406e990cb039dacb6f301b90bc74e6e5'],
  [19, 7, 2, '1f1873f291c153dd4c07316215b9a304fdf85a334563e2c53bc1dc983f88776e'],
  [19, 10, 3, 'd6180ad484bf845ebb74191decc4f82e2bccc01e9b21002de60be6eb03e7fc76'],
  [19, 11, 3, 'f02a51af4b0fa5da9cea9922e00bea14fc5f5c03e9393f5baa42c0eaa75f0e9a'],
  [20, 0, 3, '4fe978bdd7e433fd6e5e6b13f54c72721e21ff283eb44307644ad920994feda2'],
  [21, 0, 4, '02917dcc715671b0657e6906508afe7de8e2dd2a1cc77c5e020bde6074578189'],
  [21, 4, 4, 'f1be81c5a020359b15fd43166332b139d8b469c34391bb75021c12964a0d5f97'],
  [22, 0, 5, '67573398c098ad6524ac1cf71c52c969f383c7407dbae91b9321f6d4f7b29140'],
  [23, 1, 5, '850a1435fad51405c3514ca00e0b456544e4742ea402a1cadd0940cf981bcb12'],
  [24, 1, 6, '4893748a16e027e58939d1f2cda1092e0b3df637c763b04c7a0452d64cb2c5eb'],
  [25, 0, 6, '34b7d4bb22384521d90b962a038bdc5c866b9d7c3660738784e99c7ae4d254ce'],
  [25, 2, 6, '02fbb2e7c73f38efa89a76c7a32fd1eea28f21a64a511a8ba5b24cb98beb5266'],
  [25, 4, 6, '51c382246ac2bb12be514b4275c56bc71d26c10c9289ae44cdbf4e2a983a155a'],
  [25, 6, 7, '16daa1753df7e49bf94eac6ba80a9a7adc22b5abed835c710c1f097924a0b441'],
  [25, 7, 7, '3d83ab261e6672339b801107f3e7bda24ff50205ccbd5ef3377236a1a4ae120a'],
  [27, 4, 7, '38b4c85831875d9b1e906434b8edc833ae9dbfcec4ea520d129ef477900e28e0'],
  [27, 5, 7, 'f37af80a2321e01844fd256550821d26d17f9229b976082d55e7945b515d2eef'],
  [28, 0, 8, 'f37af80a2321e01844fd256550821d26d17f9229b976082d55e7945b515d2eef'],
  [28, 1, 9, 'f37af80a2321e01844fd256550821d26d17f9229b976082d55e7945b515d2eef'],
  [28, 2, 9, '9fa961b011910ab36d6e47da7f146de9e7b62d29820ee4530c61dd5bd1711040'],
] as const;

function release(version: string) {
  const match = /^0\.(1[7-9]|2[0-8])\.(0|[1-9]\d*)$/.exec(version);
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

/** Of a file with its release's version replaced; none of one that has the mark itself. */
function digestOf(bytes: Uint8Array, version: string) {
  const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  if (!source.includes('@version')) return shadowSha256(source.replaceAll(version, '@version'));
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
  const digest = digestOf(bytes, version);
  if (digest === undefined) return false;
  // Known sources outside the interval still get the catalogue's range diagnostic.
  if (!row)
    return path === 'lib/main.js'
      ? releases.some((r) => r[3] === digest)
      : sources.some(([, launcher]) => launcher === digest);
  return digest === (path === 'lib/main.js' ? row[3] : sources[row[2]]![1]);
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
      if (row) return { version, installer: row === 'newer' ? undefined : sources[row[2]]![0] };
    }
  } catch {
    // An unreadable hint leaves resolution and diagnostics to Node.
  }
}

export function esbuildLauncher(fs: FsSync, path: string) {
  const suffix = '/bin/esbuild';
  if (!path.endsWith(suffix)) return;
  const pkg = esbuildPackage(fs, path.slice(0, -suffix.length));
  if (pkg) return { name: 'esbuild', version: pkg.version };
}

export function esbuildInstallMain(fs: FsSync, id: string, dir: string | null) {
  if (!dir || id !== `${dir}/install.js`) return;
  const pkg = esbuildPackage(fs, dir);
  if (!pkg) return;
  if (pkg.installer && digestOf(fs.readFileBytesSync(id), pkg.version) !== pkg.installer) return;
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
