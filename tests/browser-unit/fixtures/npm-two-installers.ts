/**
 * One project's `node_modules`, written by rifty's npm and by npm 11.21.3 run from its own files, each
 * going on over what the other left. Node 24.16.0 + npm 11.21.3 take the same steps over the same
 * registry: there npm is both.
 */
import { createHash } from 'node:crypto';
import type { RequestListener } from 'node:http';
import { gzipSync } from 'node:zlib';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';

// The event says whose runner started it: npm's `run`/`npx` set it, a shell's bin does not.
const bin = (name: string) =>
  `#!/usr/bin/env node\nconsole.log('${name}', process.argv.slice(2).join(), process.env.npm_lifecycle_event);\n`;

export type Packages = Readonly<
  Record<string, { readonly fields: object; readonly files: Readonly<Record<string, string>> }>
>;

/** `name@version` → package.json fields and files (mode 0o644 in the archive: npm makes a command's 0o755). */
const PACKAGES: Packages = {
  'optional-build@1.0.0': {
    fields: { scripts: { install: 'node ../../a.js' } },
    files: {},
  },
  'plain@1.0.0': {
    fields: { bin: { plain: 'bin/plain.js' } },
    files: { 'bin/plain.js': bin('plain 1') },
  },
  'plain@2.0.0': {
    fields: { bin: { 'plain-next': 'bin/plain.js' } },
    files: { 'bin/plain.js': bin('plain 2') },
  },
  '@scope/tool@1.0.0': {
    fields: { bin: { scoped: 'cli.js' } },
    files: { 'cli.js': bin('scoped') },
  },
  'claim-a@1.0.0': {
    fields: { bin: { shared: 'shared.js' } },
    files: { 'shared.js': bin('claim-a') },
  },
  'claim-b@1.0.0': {
    fields: { bin: { shared: 'shared.js' } },
    files: { 'shared.js': bin('claim-b') },
  },
  // bin-links' fixBin takes the CR off the `#!` line, and only there.
  'crlf@1.0.0': {
    fields: { bin: 'crlf.js' },
    files: { 'crlf.js': "#!/usr/bin/env node\r\nconsole.log('crlf');\r\n" },
  },
  'later@1.0.0': { fields: { bin: { later: 'later.js' } }, files: { 'later.js': bin('later') } },
};

const UPSTREAM = 'https://registry.npmjs.org';

/** The registry both ask; npm on Node fetches the upstream's tarballs from it (`replace-registry-host`). */
export function registryOf(packages: Packages): RequestListener {
  const published = Object.entries(packages).map(([key, { fields, files }]) => {
    const at = key.lastIndexOf('@');
    const [name, version] = [key.slice(0, at), key.slice(at + 1)];
    const manifest = { name, version, ...fields };
    const all = { 'package.json': JSON.stringify(manifest), 'README.md': `# ${name}\n`, ...files };
    const members = Object.entries(all).flatMap(([path, text]) => {
      const body = new TextEncoder().encode(text);
      return [buildHeader(`package/${path}`, body.length, '0', { mode: 0o644 }), padToBlock(body)];
    });
    const tarball = gzipSync(concat(...members, TAR_TRAILER));
    const path = `/${name}/-/${name.split('/').at(-1)}-${version}.tgz`;
    const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
    return {
      name,
      version,
      path,
      tarball,
      entry: { ...manifest, dist: { tarball: `${UPSTREAM}${path}`, integrity } },
    };
  });
  return (request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    request.resume();
    const file = published.find((entry) => entry.path === path);
    if (file) return response.end(file.tarball);
    const versions = published.filter(({ name }) => path === `/${name}`);
    if (versions.length === 0) return response.writeHead(404).end('{"error":"Not found"}');
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        name: versions[0]!.name,
        'dist-tags': { latest: versions.at(-1)!.version },
        versions: Object.fromEntries(versions.map(({ version, entry }) => [version, entry])),
      }),
    );
  };
}

export const registry = registryOf(PACKAGES);

export const PROJECT = {
  'package.json': `${JSON.stringify(
    {
      name: 'app',
      version: '1.0.0',
      scripts: { go: 'plain a b && scoped && crlf && shared' },
      dependencies: {
        '@scope/tool': '1.0.0',
        'claim-a': '1.0.0',
        'claim-b': '1.0.0',
        crlf: '1.0.0',
        plain: '1.0.0',
      },
    },
    null,
    2,
  )}\n`,
  '.npmrc':
    'update-notifier=false\nprogress=false\ncolor=false\nunicode=false\naudit=false\nfund=false\n',
};

/**
 * `node steps.cjs <npm-cli.js> <rifty|npm|shell> <dir> <step> [+ <step>]…`: makes `<dir>` with
 * PROJECT, then each step, printing a `step {…}` line with what the command printed and the tree it
 * left (no step: a `tree {…}` line). A step is `rifty <words>` (on rifty its own npm, on Node npm), `npm <words>` (npm's files) or
 * `npx <words>` (npm's npx); with `shell`, each is the shell's `npm`/`npx` command.
 */
export const STEPS = `const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
process.umask(0o022);
// A shell's: npm's scripts find \`node\` and \`sh\`.
process.env.PATH ||= path.dirname(process.execPath) + ':/usr/bin:/bin';
const [given, own, dir, ...rest] = process.argv.slice(2);
const cli = path.resolve(given);
const npx = path.join(path.dirname(cli), 'npx-cli.js');
// Made once: a reopened sandbox goes on in it.
if (!fs.existsSync(dir)) {
  fs.mkdirSync(dir);
  for (const [name, text] of Object.entries(${JSON.stringify(PROJECT)})) fs.writeFileSync(path.join(dir, name), text);
}
process.chdir(dir);
const here = process.cwd();
const tree = () => {
  const out = {};
  const walk = (rel) => {
    for (const name of fs.readdirSync(rel || '.').sort()) {
      const at = rel ? rel + '/' + name : name;
      const stat = fs.lstatSync(at);
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isSymbolicLink()) out[at] = ['link', fs.readlinkSync(at)];
      else if (stat.isDirectory()) { out[at] = ['dir', mode]; walk(at); }
      else out[at] = ['file', mode, fs.readFileSync(at, 'utf8')];
    }
  };
  walk('');
  return out;
};
const clean = (text) => text.replaceAll(here, '<here>').replace(/ in \\d+(?:\\.\\d+)?(?:ms|s|m)\\n/g, ' in <time>\\n');
const run = (line) => new Promise((resolve) => {
  const [by, ...words] = line.split(' ');
  const done = (error, stdout, stderr) => resolve({ code: error ? (error.code ?? error.signal) : 0, stdout: clean(stdout), stderr: clean(stderr) });
  if (own === 'shell' || (by === 'rifty' && own === 'rifty'))
    cp.exec([by === 'npx' ? 'npx' : 'npm', ...words].join(' '), done);
  else cp.execFile(process.execPath, [by === 'npx' ? npx : cli, ...words], done);
});
(async () => {
  // No step: the tree alone (a reopened sandbox's, before it goes on).
  if (rest.length === 0) return console.log('tree ' + JSON.stringify(tree()));
  for (const line of rest.join(' ').split(' + ')) console.log('step ' + JSON.stringify({ line, ...(await run(line)), tree: tree() }));
})();
`;

export interface Step {
  readonly line: string;
  readonly code: number | string;
  readonly stdout: string;
  readonly stderr: string;
  readonly tree: Readonly<Record<string, readonly string[]>>;
}

const stepsIn = (out: string): Step[] =>
  [...out.matchAll(/^step (.*)$/gm)].map((match) => JSON.parse(match[1]!));

/** Each scenario's steps, in a directory of its own. */
export const SCENARIOS = {
  'npm over rifty': [
    'rifty install',
    'npm install later',
    'npm run go',
    'npm rm claim-b',
    'npm ls',
    // `unicode=false` in PROJECT keeps both sides' tree ASCII; here both draw it.
    'npm ls --unicode',
    'npx later x',
    'npx scoped',
  ],
  'npm install over rifty changes nothing': ['rifty install', 'npm install'],
  // npm ci removes each entry of rifty's tree, its record too, then installs.
  'npm ci over rifty': ['rifty install', 'npm ci', 'npm run go', 'npm ls'],
  'rifty over npm': [
    'npm install',
    'rifty install later',
    'rifty install plain@2.0.0',
    'rifty uninstall claim-a',
    // npm links the survivor of `shared` now; rifty did at once.
    'npm install',
    'npm ls',
  ],
  // npm of the image (replace) first; reopened in fallback, rifty's npm installs and removes.
  'rifty over npm, reopened': [
    'npm install',
    'rifty install later',
    'rifty install plain@2.0.0',
    'rifty uninstall claim-a',
    'npm ls',
  ],
  // The npm of the image, whose files are not the project's to write.
  'npm alone': [
    'npm install',
    'npm install later',
    'npm run go',
    'npm rm claim-b',
    'npm ls',
    'npx later x',
  ],
} as const;
export type Scenario = keyof typeof SCENARIOS;
export type Outcomes = Record<Scenario, Step[]>;

/** The `node` arguments of `names` (their steps `from`…`to`), each in a directory of its own. */
export const argsOf = (
  cli: string,
  own: 'rifty' | 'npm' | 'shell',
  names: readonly Scenario[],
  from = 0,
  to?: number,
): [Scenario, string][] =>
  names.map((name) => [
    name,
    `../steps.cjs ${cli} ${own} ${name.replace(/\W+/g, '-')} ${SCENARIOS[name].slice(from, to).join(' + ')}`,
  ]);

/** What each scenario's `node` printed, by scenario. */
export const outcomesOf = (printed: readonly (readonly [Scenario, string])[]): Outcomes => {
  const out: Partial<Outcomes> = {};
  for (const [name, text] of printed) out[name] = [...(out[name] ?? []), ...stepsIn(text)];
  return out as Outcomes;
};

/** rifty's record of its install (ADR-0261), which npm does not make. */
export const RECORD = 'node_modules/.rifty-install-stamp.json';

/**
 * ADR-0633's declared divergence: when one claimant of a command goes, rifty links the other at once
 * (bin-links' fixBin makes its target 0o755); npm drops the link and links the survivor on its next
 * install, which over rifty's tree has nothing left to change. By step index.
 */
const goes = (step: Step): Step => {
  const target = step.tree['node_modules/claim-b/shared.js']!;
  const tree = {
    ...step.tree,
    'node_modules/.bin/shared': ['link', '../claim-b/shared.js'],
    'node_modules/claim-b/shared.js': [target[0]!, '755', target[2]!],
  };
  return { ...step, tree };
};
const DECLARED: Partial<Record<Scenario, Record<number, (step: Step) => Step>>> = {
  'rifty over npm': {
    3: goes,
    4: (step) => ({ ...step, stdout: step.stdout.replace('changed 1 package', 'up to date') }),
  },
  // Until npm's next install.
  'rifty over npm, reopened': { 3: goes, 4: goes },
};

/**
 * Per step: rifty's exit code, tree (its record aside) and, for npm's own commands, output are
 * Node's; `record` says after which steps the record is there.
 */
export function expectAsOnNode(
  expect: (value: unknown, about: string) => { toEqual(expected: unknown): void },
  rifty: Partial<Outcomes>,
  native: Partial<Outcomes>,
  record: (name: Scenario, line: string, before: boolean) => boolean,
): void {
  for (const [name, steps] of Object.entries(native) as [Scenario, Step[]][]) {
    let present = false;
    const got = rifty[name]!;
    expect(
      got.map(({ line }) => line),
      name,
    ).toEqual(steps.map(({ line }) => line));
    for (const [i, step] of steps.entries()) {
      const { [RECORD]: kept, ...tree } = got[i]!.tree;
      const about = `${name}: ${step.line}`;
      const on = DECLARED[name]?.[i]?.(step) ?? step;
      present = record(name, step.line, present);
      expect({ code: got[i]!.code, tree, [RECORD]: kept !== undefined }, about).toEqual({
        code: on.code,
        tree: on.tree,
        [RECORD]: present,
      });
      if (!step.line.startsWith('rifty '))
        expect({ stdout: got[i]!.stdout, stderr: got[i]!.stderr }, about).toEqual({
          stdout: on.stdout,
          stderr: on.stderr,
        });
    }
  }
}
