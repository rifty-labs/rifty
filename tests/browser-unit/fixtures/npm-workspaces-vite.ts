/** A fresh monorepo: a Vite app over a library of its own, which a script builds. */
import { readFileSync } from 'node:fs';

const json = (value: object) => `${JSON.stringify(value, null, 2)}\n`;
const FILES: Readonly<Record<string, string>> = {
  // Else the npm of the image asks the registry for a newer npm.
  '.npmrc': 'update-notifier=false\n',
  'package.json': json({
    name: 'monorepo',
    private: true,
    workspaces: ['apps/*', 'packages/*'],
    scripts: {
      build: 'npm run build --workspaces --if-present',
      dev: 'npm run dev -w apps/web --',
    },
  }),
  'packages/core/package.json': json({
    name: '@mono/core',
    version: '1.0.0',
    type: 'module',
    exports: './dist/index.js',
    scripts: { prepare: 'node build.mjs', build: 'node build.mjs' },
  }),
  'packages/core/build.mjs': `import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('dist', { recursive: true });
copyFileSync('src.js', 'dist/index.js');
console.log('core is built');
`,
  'packages/core/src.js': 'export const answer = (n) => `built ${n * 2}`;\n',
  'packages/docs/package.json': json({ name: 'docs', version: '1.0.0' }),
  'apps/web/package.json': json({
    name: 'web',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: { dev: 'vite --host 127.0.0.1 --port 5174 --strictPort', build: 'vite build' },
    dependencies: { '@mono/core': '*' },
    devDependencies: { vite: '7.3.6' },
  }),
  'apps/web/index.html':
    '<!doctype html><main id="app"></main><script type="module" src="/main.ts"></script>\n',
  'apps/web/main.ts': `import { answer } from '@mono/core';
const n: number = 21;
document.querySelector('#app')!.textContent = answer(n);
`,
};

/** Its files, with the lock npm writes for them over the packages of the gate's lock of Vite. */
export function monorepo(viteLock: 'bu-vite-7.3.6-dev' | 'nocoi-vite-7.3.6-dev') {
  const at = `tests/registry-locks/${viteLock}/package-lock.json`;
  const { packages, ...rest } = JSON.parse(readFileSync(at, 'utf8'));
  const own = (path: string) => {
    const { scripts, type, exports, private: _, ...entry } = JSON.parse(FILES[path]!);
    return entry;
  };
  const link = (resolved: string) => ({ resolved, link: true });
  const lock = {
    ...rest,
    name: 'monorepo',
    version: undefined,
    packages: {
      ...packages,
      '': own('package.json'),
      'apps/web': { ...own('apps/web/package.json'), name: undefined },
      'packages/core': own('packages/core/package.json'),
      'packages/docs': { ...own('packages/docs/package.json'), name: undefined },
      'node_modules/@mono/core': link('packages/core'),
      'node_modules/docs': link('packages/docs'),
      'node_modules/web': link('apps/web'),
    },
  };
  const files: Record<string, string> = { ...FILES, 'package-lock.json': json(lock) };
  return files;
}

/** Without its `prepare`: an install nobody typed refuses a package with one (`npm-client.lifecycle.*`). */
export function opened(files: ReturnType<typeof monorepo>): Readonly<Record<string, string>> {
  const core = 'packages/core/package.json';
  const { scripts, ...manifest } = JSON.parse(files[core]!);
  return { ...files, [core]: json({ ...manifest, scripts: { build: scripts.build } }) };
}

/** In turn, each from the root, exit 0; `npm run dev` comes after them. */
export const LINES = [
  'npm ci',
  'npm install',
  'npm run build',
  'grep -l "built" apps/web/dist/assets/*.js',
] as const;
