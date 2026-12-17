import type { FsSync } from '@riftydev/vfs';
import { shadowSha256 } from '../internal/sync-sha256.ts';

// SHA-256 of package/install.js across the admitted npm releases. Never consume an edit.
const installers = [
  '97427508f98287d50b8001d36954fa547cdf73705d699c85de9f87c1c5ca909f',
  '7591ca18fd0c82508fd14175c90354ff3728be090c97fd7ef4997b9c99459149',
  '417cbbaf3ea9cb878011832b70eeaa00ce49419a0589cbbf4b65d258c4d7c1dd',
  '10f6fa3644d8d23d066ff67b0ae449074e75884503546a9fedb667f1dcb9ade2',
  '37fdf9e431a9c2419fe7e939fcd5c8c941b17b00a33a7e452781118d788de918',
  '612294e278914443bdcf81cb17f54afec34dbdd2ebd999a6ee187912320cc315',
];

function generation(version: string) {
  const [, minor = -1, patch = -1] = version.split('.').map(Number);
  if (minor === 21) return 0;
  if (minor < 24 || (minor === 24 && patch === 0)) return 1;
  if (minor < 25 || (minor === 25 && patch < 6)) return 2;
  if (minor < 28) return 3;
  return minor === 28 && patch === 0 ? 4 : 5;
}

// Preserve installed companions and custom launchers. The upstream launcher embeds its version.
const launchers = [
  'c799a6bc2bf7d18b343b862b7f3f55e65353f54438c1f8207bc2d5081d70fda0',
  '858f6ecf0cc07743b1b9ec9af5b5fe2c1053441a1da295fc9a4a289172e05bcc',
  '4e7674842ad101ca481f3b96335aa901d17a12ce1c31a2ba20995d37a048109b',
  '5d8cacf10b726ede5dc6ed9b4eef8ab46476750cbce929473db04b55eaca2262',
];

export function esbuildLauncher(bytes: Uint8Array, version: string) {
  if (!version) return false;
  const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  return (
    shadowSha256(source.replaceAll(version, '@version')) ===
    launchers[Math.min(generation(version), 3)]
  );
}

export function esbuildInstallMain(fs: FsSync, id: string, dir: string | null) {
  if (!dir || id !== `${dir}/install.js`) return;
  const pkg = JSON.parse(new TextDecoder().decode(fs.readFileBytesSync(`${dir}/package.json`)));
  if (
    pkg?.name !== 'esbuild' ||
    typeof pkg.version !== 'string' ||
    pkg.scripts?.postinstall !== 'node install.js'
  )
    return;
  if (shadowSha256(fs.readFileBytesSync(id)) !== installers[generation(pkg.version)]) return;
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
