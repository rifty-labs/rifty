/**
 * `create-vite` 9.4.2 react-ts with `tailwindcss` and `@tailwindcss/vite` 4.3.5, in the Workbench
 * terminal: `npm install`, `npx vite build` (files equal to Node's, `node-oracle.json`), `npm run dev`
 * and a class edit. `@tailwindcss/node` calls `module.registerHooks({ resolve })` when it loads
 * (ADR-0652). The template's `npm run build` runs `tsc -b` first, and TypeScript 7 is a native
 * binary (compat/package-tooling.md).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import nodeOracle from './fixtures/vite-tailwind/node-oracle.json' with { type: 'json' };

const fixtureRoot = new URL('./fixtures/vite-tailwind/', import.meta.url);
const projectFiles = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(new URL(dir, fixtureRoot), { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}${entry.name}`;
      if (entry.isDirectory()) return Object.entries(projectFiles(`${path}/`));
      if (path === 'node-oracle.json') return [];
      return [[`/${path}`, readFileSync(new URL(path, fixtureRoot), 'utf8')]];
    }),
  );
const DUMP = `const fs=require('fs'),p=require('path');const w=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?w(p.join(d,e.name)):[p.join(d,e.name)]);console.log(JSON.stringify(w('dist').sort().map(f=>[f,require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex')])))`;

test('create-vite react-ts with Tailwind 4 builds and serves, and a class edit reaches the page', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const files = projectFiles('');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-vite-tailwind',
    persistence: 'ephemeral',
    plan: {
      kind: 'vite',
      id: 'scratch',
      starterId: 'vite-tailwind',
      templateId: 'browser-unit:vite-tailwind',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-vite-tailwind/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-vite-tailwind'),
        ...files,
      },
      firstMaterialization: { kind: 'install' },
      port: 5174,
    },
  });
  try {
    const run = async (line: string) => {
      const result = await execLine(page, line);
      expect(result.exit, result.out).toBe(0);
      return result.out;
    };
    await run('npm install');
    await run('npx vite build');
    expect(Object.fromEntries(JSON.parse(await run(`node -e "${DUMP}"`)))).toEqual(nodeOracle.dist);

    const server = await page.evaluateHandle(async (fixtureUrl) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      const terminal = fixture.currentProject().terminals.open();
      let log = '';
      terminal.attach((chunk: string) => {
        log += chunk;
      });
      const ready = new Promise<string>((resolve) =>
        fixture
          .currentSessionTools()
          .previews.subscribe((entries: { port: number; url: string }[]) => {
            const live = entries.find((entry) => entry.port === 5173);
            if (live) resolve(live.url);
          }),
      );
      const dev = terminal.run('npm run dev');
      const url = await Promise.race([
        ready,
        dev.exited.then(() => {
          throw Error(log);
        }),
      ]);
      const frame = document.createElement('iframe');
      frame.src = url;
      document.body.append(frame);
      return { dev, log: () => log };
    }, sealedWorkbenchFixtureUrl);
    try {
      const app = page.frameLocator('iframe');
      const color = () => app.locator('h1').evaluate((element) => getComputedStyle(element).color);
      const button = app.locator('button');
      await expect(button, await server.evaluate(({ log }) => log())).toHaveText('Count is 0', {
        timeout: 60_000,
      });
      // Tailwind's `text-red-500`; `prose` is the plugin's.
      expect(await color()).toBe('oklch(0.637 0.237 25.331)');
      const main = app.locator('main');
      expect(await main.evaluate((element) => getComputedStyle(element).marginTop)).toBe('13px');
      expect(await main.evaluate((element) => getComputedStyle(element).maxWidth)).not.toBe('none');
      await button.click();
      await expect(button).toHaveText('Count is 1');
      const source = files['/src/App.tsx'] as string;
      await writeOwnerFile(
        page,
        '/scratch/src/App.tsx',
        source.replace('text-red-500', 'text-blue-600'),
      );
      await expect.poll(color, { timeout: 30_000 }).toBe('oklch(0.546 0.245 262.881)');
      // A hot update, not a reload.
      await expect(button).toHaveText('Count is 1');

      // A plugin of the project, and what it imports, is loaded anew after each edit: Tailwind
      // imports `plugin.js?id=<time>`, and loads it with jiti when the loader refuses the second.
      const write = (path: string, text: string) =>
        writeOwnerFile(page, `/scratch/src/${path}`, text);
      const width = () =>
        app.locator('h1').evaluate((element) => getComputedStyle(element).borderTopWidth);
      await write('width.js', "export const width = '3px';\n");
      await write(
        'plugin.js',
        `import { width } from './width.js';
export default ({ addUtilities }) =>
  addUtilities({ '.edged': { borderTop: \`\${width} solid\` } });
`,
      );
      await write('index.css', `${files['/src/index.css']}@plugin "./plugin.js";\n`);
      await write('App.tsx', source.replace('text-red-500', 'text-blue-600 edged'));
      await expect.poll(width, { timeout: 30_000 }).toBe('3px');
      await write('width.js', "export const width = '5px';\n");
      await expect.poll(width, { timeout: 30_000 }).toBe('5px');
    } finally {
      await server.evaluate(async ({ dev }) => {
        await dev.stop();
        await dev.close();
      });
    }
  } finally {
    await closeOwner(page);
  }
});
