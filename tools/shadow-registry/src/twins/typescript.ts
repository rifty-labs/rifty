import type { FsSync } from '@riftydev/vfs';

/** From 7 on `lib/tsc.js` launches a native binary; before, it is the compiler itself. */
export const hasNativeTsc = (version: string) => !/^[0-6]\./.test(version);

const LAUNCHER = /^(.*)\/(?:bin\/tsc(?:\.js)?|lib\/tsc\.js)$/;

export function typescriptLauncher(fs: FsSync, path: string) {
  const dir = LAUNCHER.exec(path)?.[1];
  if (dir === undefined) return;
  try {
    const pkg = JSON.parse(new TextDecoder().decode(fs.readFileBytesSync(`${dir}/package.json`)));
    if (pkg?.name === 'typescript' && typeof pkg.version === 'string' && hasNativeTsc(pkg.version))
      return { name: 'typescript', version: pkg.version as string };
  } catch {
    // An unreadable hint leaves resolution and diagnostics to Node.
  }
}
