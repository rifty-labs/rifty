/**
 * Two monorepos' names, versions and scripts as they are (google-gemini/gemini-cli 65067659da,
 * apollographql/apollo-server a1803e74b8), over a program that says who started it and where in place of
 * `tsc`, `vitest` and the projects' own files: npm's order, words and exit codes without an install.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { extractNpm } from './npm-express/oracle.ts';

interface Manifest {
  readonly name: string;
  readonly scripts: Readonly<Record<string, string>>;
}

const GEMINI = [
  'npm run typecheck',
  'npm run build:packages',
  'FAIL=@google/gemini-cli-core npm run typecheck',
  'npm run predocs:settings',
  'npm run start:a2a-server',
  'npm run build -w packages/cli --workspace=@google/gemini-cli-sdk',
  'npm run typecheck -w nobody',
  // In a member: npm finds the root above it. `posttest` starts npm once more.
  'cd packages/cli && npm test -- --x',
  'cd packages/core/src && FAIL=@google/gemini-cli-core npm run typecheck',
  'cd packages/test-utils && npm run nope',
  // The nested npm writes the file itself.
  'npm run build -w @google/gemini-cli-devtools > build.log; echo $?; cat build.log',
];
const APOLLO = [
  'npm run compile',
  'npm test -- a',
  'npm test --workspaces --if-present',
  'npm test --workspaces',
  'npm run pbjs-esm -w @apollo/usage-reporting-protobuf',
  'cd packages/server && npm test',
];

const WHO = `#!/usr/bin/env node
const { env, argv } = process;
const root = env.npm_config_local_prefix;
const at = (path) => path.replace(root, '<root>');
console.log([at(argv[1]).split('/').at(-1), ...argv.slice(2), '|', env.npm_package_name, env.npm_lifecycle_event, at(process.cwd()), at(env.INIT_CWD)].join(' '));
if (env.FAIL && env.FAIL === env.npm_package_name) process.exitCode = 2;
`;

// npm's link, as a file: a page writes none.
const COMMAND = "#!/usr/bin/env node\nimport('../who/who.cjs');\n";

function project(repo: string, programs: readonly string[]): Record<string, string> {
  const manifests: Record<string, Manifest> = JSON.parse(
    readFileSync(`tests/browser-unit/fixtures/npm-workspaces/${repo}.json`, 'utf8'),
  );
  const files: Record<string, string> = {
    '.npmrc': 'update-notifier=false\n',
    'packages/core/src/a.ts': '',
  };
  for (const [dir, manifest] of Object.entries(manifests))
    files[join(dir, 'package.json')] = JSON.stringify(manifest);
  files['node_modules/who/who.cjs'] = WHO;
  for (const path of programs) files[path] = path.startsWith('node_modules/.bin/') ? COMMAND : WHO;
  return files;
}

const bin = (name: string) => `node_modules/.bin/${name}`;
export const PROJECTS: Readonly<
  Record<string, { readonly files: Record<string, string>; readonly lines: readonly string[] }>
> = {
  'gemini-cli': {
    files: project('gemini-cli', [
      bin('tsc'),
      bin('vitest'),
      'scripts/build_package.js',
      'packages/a2a-server/dist/src/http/server.js',
      'packages/devtools/esbuild.client.js',
      'packages/vscode-ide-companion/esbuild.js',
    ]),
    lines: GEMINI,
  },
  'apollo-server': {
    files: project('apollo-server', [
      bin('tsc'),
      bin('vitest'),
      bin('apollo-pbjs'),
      'scripts/precompile.mjs',
      'scripts/postcompile.mjs',
    ]),
    lines: APOLLO,
  },
};

/** What a line said and its exit code, without the terminal's colours and spinner; npm's log file is the run's own. */
export const said = (out: string, exit: number | null, root: string) => [
  ...stripVTControlCharacters(out)
    .replaceAll(/[\r\u2800-\u28ff]/g, '')
    .replaceAll(root, '<root>')
    .split('\n')
    .filter((text) => !text.startsWith('npm error A complete log of this run')),
  `=> ${exit}`,
];

/** What npm 11.21.3 says to each line. */
export function onNode({ files, lines }: (typeof PROJECTS)[string]) {
  const dir = mkdtempSync(join(tmpdir(), 'npm-workspaces-'));
  try {
    extractNpm(dir);
    const app = join(dir, 'app');
    mkdirSync(join(dir, 'bin'));
    symlinkSync(join(dir, 'package/bin/npm-cli.js'), join(dir, 'bin/npm'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), text, { mode: 0o755 });
    }
    const PATH = `${join(dir, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`;
    return lines.map((line) => {
      const run = (text: string) =>
        spawnSync('/bin/sh', ['-c', text], {
          cwd: app,
          env: { PATH, HOME: dir },
          encoding: 'utf8',
          timeout: 30_000,
        });
      const both = run(`exec 2>&1; ${line}`);
      const apart = run(line);
      return {
        both: said(both.stdout, both.status, app),
        stdout: said(apart.stdout, apart.status, app),
        stderr: said(apart.stderr, apart.status, app),
      };
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
