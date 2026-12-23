import { createTwinSubstitutionHook } from '@riftydev/runtime-js/loader';
import {
  browserTwinHooks,
  browserTwinLauncher,
} from '@riftydev/shadow-registry/runtime/twin-triggers';
import { TWIN_CATALOGUE } from '@riftydev/shadow-registry/twins';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createTwinPreparation } from './no-coi-twin-preparation.ts';

const DIR = '/app/node_modules/typescript';
const TWIN = '/twins/ts';

function setup(version: string, name = 'typescript') {
  const fs = new MemoryFsSync();
  for (const [dir, pkg] of [
    [DIR, { name, version }],
    [TWIN, { name: '@typescript/typescript-wasip1-wasm', version }],
  ] as const) {
    fs.mkdirSync(`${dir}/dist`, { recursive: true });
    fs.writeFileSync(`${dir}/package.json`, JSON.stringify(pkg));
    fs.writeFileSync(`${dir}/dist/index.js`, 'x');
  }
  const hook = createTwinSubstitutionHook(fs, {
    ...browserTwinHooks,
    catalogue: TWIN_CATALOGUE,
    ensureTwin: () => TWIN,
  });
  return {
    fs,
    redirect: (file: string) =>
      hook.redirect(`${DIR}/${file}`, { dir: DIR, pkg: { name, version } }, new Uint8Array([1])),
  };
}

describe('typescript twin', () => {
  it.each(['7.1.2', '7.1.9', '7.4.0'])(
    '%s: tsc is the wasip1 build, the rest its own',
    (version) => {
      const { redirect } = setup(version);
      expect(redirect('lib/tsc.js')).toBe(`${TWIN}/dist/index.js`);
      expect(redirect('lib/version.cjs')).toBeUndefined();
    },
  );

  it.each(['5.9.3', '6.0.3'])('%s: lib/tsc.js is the compiler itself', (version) => {
    const { fs, redirect } = setup(version);
    expect(redirect('lib/tsc.js')).toBeUndefined();
    expect(browserTwinLauncher(fs, `${DIR}/bin/tsc`)).toBeUndefined();
  });

  it.each(['7.0.2', '7.1.1-rc', '7.2.0-dev.20261217.1', '8.0.0'])(
    '%s: refused by name, never run on another version',
    (version) => {
      expect(() => setup(version).redirect('lib/tsc.js')).toThrow(
        `twin-catalogue.typescript@${version}.range`,
      );
    },
  );

  it('without COI only a program that is tsc prepares it, from npm’s `.bin` link or rifty’s file', async () => {
    const { fs } = setup('7.1.2');
    const bin = '/app/node_modules/.bin';
    fs.mkdirSync(`${DIR}/bin`);
    fs.writeFileSync(`${DIR}/bin/tsc`, 'x');
    fs.mkdirSync(bin);
    fs.writeFileSync(`${bin}/tsc`, "#!/usr/bin/env node\nimport('../typescript/bin/tsc');\n");
    fs.symlinkSync('../typescript/bin/tsc', `${bin}/linked`);
    fs.writeFileSync(
      '/app/node_modules/.package-lock.json',
      JSON.stringify({ packages: { 'node_modules/typescript': { version: '7.1.2' } } }),
    );
    fs.writeFileSync('/app/main.js', 'x');
    const prepare = createTwinPreparation(
      fs,
      fs,
      '/twins/',
      async () => undefined,
      () => undefined,
    );
    const names = async (entry: string) =>
      (await prepare('/app', entry)).results.map(({ name, version }) => `${name}@${version}`);
    for (const entry of [`${bin}/tsc`, `${bin}/linked`, `${DIR}/bin/tsc`])
      expect(await names(entry)).toEqual(['@typescript/typescript-wasip1-wasm@7.1.2']);
    expect(await names('/app/main.js')).toEqual([]);
    expect(browserTwinLauncher(setup('7.1.2', 'other').fs, `${DIR}/bin/tsc`)).toBeUndefined();
  });
});
