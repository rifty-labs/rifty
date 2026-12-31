/** Local `npx <bin>` in a monorepo whose packages a setting chooses, and npm 11.21.3 over the same files. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { extractNpm } from './npm-express/oracle.ts';

const PROBE = `const { env } = process;
console.log(JSON.stringify({ cwd: process.cwd(), name: env.npm_package_name, init: env.INIT_CWD }));
`;
const monorepo = (dir: string, npmrc?: string): Record<string, string> => ({
  [`${dir}/package.json`]: '{"name":"root","version":"1.0.0","workspaces":["ws/*"]}',
  [`${dir}/ws/a/package.json`]:
    '{"name":"a","version":"1.0.0","scripts":{"here":"npx probe","there":"npm_config_workspace=b npx probe"}}',
  [`${dir}/ws/a/sub/keep`]: '',
  [`${dir}/ws/b/package.json`]: '{"name":"b","version":"1.0.0"}',
  // The pattern names it; without package.json it is no member.
  [`${dir}/ws/without/node_modules/keep`]: '',
  [`${dir}/ws/without/sub/keep`]: '',
  [`${dir}/node_modules/.bin/probe`]: "#!/usr/bin/env node\nimport('../../probe.cjs');\n",
  // Of two programs npm picks none; `b` has one of that name.
  [`${dir}/node_modules/multi/package.json`]:
    '{"name":"multi","version":"1.0.0","bin":{"x":"x.js","y":"y.js"}}',
  [`${dir}/ws/b/node_modules/.bin/multi`]:
    "#!/usr/bin/env node\nimport('../../../../probe.cjs');\n",
  [`${dir}/probe.cjs`]: PROBE,
  ...(npmrc === undefined ? {} : { [`${dir}/.npmrc`]: npmrc }),
});
export const files: Record<string, string> = {
  ...monorepo('plain'),
  ...monorepo('rc', 'workspace=b\n'),
  ...monorepo('all', 'workspaces=true\n'),
  // A project without workspaces.
  'single/package.json': '{"name":"single","version":"1.0.0"}',
  'single/node_modules/.bin/probe': "#!/usr/bin/env node\nimport('../../probe.cjs');\n",
  'single/probe.cjs': PROBE,
};
/** Source × value × place. */
export const cases = [
  'cd plain && npm_config_workspace=b npx probe',
  'cd plain/ws/a && npm_config_workspace=b npx probe',
  'cd plain && npm_config_workspace=ws npx probe',
  'cd plain && npm_config_workspace=nope npx probe',
  'cd rc && npx probe',
  'cd rc/ws/a/sub && npx probe',
  'cd plain && npm_config_workspaces=true npx probe',
  'cd plain/ws/a/sub && npm_config_workspaces=true npx probe',
  'cd all && npx probe',
  'cd plain/ws/a && npm_config_workspaces=false npx probe',
  'cd plain/ws/a && npm_config_include_workspace_root=true npx probe',
  'cd plain && npm_config_workspaces=false npx probe',
  'cd plain && npm_config_include_workspace_root=true npx probe',
  'cd plain && npx probe',
  'cd plain/ws/a/sub && npx probe',
  'cd plain/ws/without/sub && npx probe',
  // From a script: `INIT_CWD` stays that of `npm run`.
  'cd plain/ws/a/sub && npm run here',
  'cd plain/ws/a/sub && npm run there',
  // The setting chooses what npm would start without it.
  'cd plain/ws/a && npm_config_workspaces=true npx probe',
  'cd plain/ws/a && npm_config_workspace=a npx probe',
  'cd plain/ws/a/sub && npm_config_workspace=a npx probe',
  'cd plain/ws/a && npm_config_workspace=. npx probe',
  'cd plain/ws/a && npm_config_workspace=../a/ npx probe',
  'cd plain/ws/a && npm_config_workspace=.. npx probe',
  'cd plain && npm_config_workspace=nope npm_config_include_workspace_root=true npx probe',
  'cd plain && npm_config_workspace=b npx multi',
  'cd plain && npm_config_workspace=nope npx multi',
  'cd plain/ws/a && npm_config_workspace=a npm_config_workspaces=false npx probe',
  'cd plain/ws/a && npm_config_workspace=a npm_config_include_workspace_root=true npx probe',
  'cd plain/ws/a && npm_config_include_workspace_root=false npx probe',
  'cd plain/ws/without/sub && npm_config_workspaces=false npx probe',
  'cd single && npm_config_workspaces=false npx probe',
  'cd single && npm_config_include_workspace_root=true npx probe',
  // None to choose.
  'cd single && npm_config_workspaces=true npx probe',
  'cd single && npm_config_workspace=x npx probe',
  'cd plain/ws/without/sub && npm_config_workspaces=true npx probe',
  // npm's look for its own update is no part of it, and the lock lane's registry refuses it.
].map((line) => `export npm_config_update_notifier=false; ${line}`);

/** Each start of the program, and what npm said of an error. A terminal's colors and spinner aside. */
export function measured(exit: number | null, out: string, root: string) {
  const text = stripVTControlCharacters(out);
  const runs = [...text.matchAll(/\{"cwd".*?\}/g)].map(([run]) => JSON.parse(run));
  const said = [...text.matchAll(/npm error .*/g)]
    .map(([line]) => line)
    .filter((line) => !/complete log/.test(line));
  return JSON.parse(JSON.stringify({ exit, runs, said }).replaceAll(root, '<root>'));
}

export function oracle() {
  const dir = mkdtempSync(join(tmpdir(), 'npx-workspace-'));
  try {
    extractNpm(dir);
    const app = join(dir, 'app');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    for (const name of ['npm', 'npx'])
      symlinkSync(join(dir, 'package/bin', `${name}-cli.js`), join(bin, name));
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), body, { mode: 0o755 });
    }
    const PATH = `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`;
    return cases.map((line) => {
      const run = spawnSync('/bin/sh', ['-c', line], {
        cwd: app,
        env: { PATH, HOME: dir, PWD: app, npm_config_cache: join(dir, 'cache') },
        encoding: 'utf8',
        timeout: 30000,
      });
      if (run.error) throw run.error;
      return measured(run.status, run.stdout + run.stderr, app);
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
