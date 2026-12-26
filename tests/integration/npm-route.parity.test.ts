import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NPM_ALIASES,
  NPM_COMMANDS,
  NPM_FLAGS,
  NPM_SHORTHANDS,
  NPM_TEXT_OPTIONS,
  NPM_VALUE_OPTIONS,
} from '../../packages/workbench/src/glue/npm-names.ts';
import {
  npmCommandName,
  parseNpmArguments,
  routeNpm,
} from '../../packages/workbench/src/glue/npm-route.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

interface Parsed {
  readonly usage?: boolean;
  readonly version?: boolean;
  readonly versions?: boolean;
  readonly argv: { readonly remain: readonly string[] };
}

// npm 11.21.3's own command list, option definitions and nopt.
let list: {
  commands: string[];
  aliases: Record<string, string>;
  deref(name: string): string | undefined;
};
let definitions: Record<string, { type: unknown }>;
let shorthands: Record<string, string[]>;
let parse: (argv: readonly string[]) => Parsed;

const dir = mkdtempSync(join(tmpdir(), 'rifty-npm-route-'));
beforeAll(() => {
  extractNpm(dir);
  const require = createRequire(join(dir, 'package/package.json'));
  list = require('./lib/utils/cmd-list.js');
  ({ definitions, shorthands } = require('@npmcli/config/lib/definitions'));
  const nopt = require('nopt');
  const types = Object.fromEntries(Object.entries(definitions).map(([k, d]) => [k, d.type]));
  parse = (argv) => nopt(types, shorthands, [...argv], 0);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('npm names are npm 11.21.3’s', () => {
  it('commands, aliases, options', () => {
    expect(NPM_COMMANDS).toEqual(list.commands);
    expect(NPM_ALIASES).toEqual(list.aliases);
    const types = Object.entries(definitions).map(
      ([name, { type }]) => [name, [type].flat()] as const,
    );
    const boolean = types.filter(([, type]) => type.includes(Boolean)).map(([name]) => name);
    const text = types.filter(([, t]) => t.length === 1 && t[0] === String).map(([name]) => name);
    expect(NPM_FLAGS).toEqual(boolean);
    expect(NPM_TEXT_OPTIONS).toEqual(text);
    expect(NPM_VALUE_OPTIONS).toEqual(
      types.map(([name]) => name).filter((n) => !boolean.includes(n) && !text.includes(n)),
    );
    expect(NPM_SHORTHANDS).toEqual(
      Object.fromEntries(
        Object.entries(shorthands).map(([name, to]) => [name, to.join(':').replace(/^--/, '')]),
      ),
    );
  });

  it('a typed name is the command npm takes it for', () => {
    const names = [...list.commands, ...Object.keys(list.aliases), 'installTest', 'nope', '', 'x'];
    const prefixes = names.flatMap((name) =>
      Array.from({ length: name.length }, (_, end) => name.slice(0, end + 1)),
    );
    for (const name of prefixes)
      expect([name, npmCommandName(name)]).toEqual([name, list.deref(name)]);
  });
});

/** Every pair of these words, and the pairs with one of `LAST` after them: options with and without a value, shorthands, `--`. */
const WORDS = [
  'ls',
  'run',
  'fix',
  'true',
  'false',
  'always',
  '-v',
  '-h',
  '-?',
  '-gp',
  '-gv',
  '-s',
  '-w',
  '-C',
  '--',
  '---',
  '-',
  '--global',
  '--no-usage',
  '--no-global',
  '--no-tag',
  '--vers',
  '--versions',
  '--usage=false',
  '--version=true',
  '--global=x',
  '--registry',
  '--registry=x',
  '--reg',
  '--tag',
  '--otp',
  '--message',
  '--color',
  '--browser',
  '--no-browser',
  '--loglevel',
  '--silent',
  '--unknown',
  '--unknown=x',
  '--no-unknown',
  '-Z',
];
const LAST = ['ls', 'true', '--', '-s', '--global=x'];

describe('npm arguments are read as npm reads them', () => {
  const words = (argv: readonly string[]) => argv.flatMap((arg) => arg.split('=')).sort();
  /** One line per reading; ours and npm's compare as text, 10 000 of them. */
  const readings = (argv: readonly string[]) => {
    const npm = parse(argv);
    const ours = parseNpmArguments(argv);
    const { remain } = npm.argv;
    const version = npm.version === true || npm.versions === true;
    // Without the command the same words are left: `--flag=command` keeps its flag.
    const left = remain.length === 0 ? argv : [remain[0]!, ...ours.rest];
    return [
      JSON.stringify([argv, ours.remain, ours.usage, ours.version, words(left)]),
      JSON.stringify([argv, remain, npm.usage === true, version, words(argv)]),
    ] as const;
  };
  const same = (argv: readonly string[]) => {
    const [ours, npm] = readings(argv);
    if (ours !== npm) expect(ours).toBe(npm);
  };
  it('two and three words', () => {
    for (const a of WORDS)
      for (const b of WORDS) {
        same([a, b]);
        for (const c of LAST) same([a, b, c]);
      }
  });
});

describe('who answers', () => {
  it.each([
    ['install express', ['install', 'express']],
    ['i', ['install']],
    ['--silent i -D x', ['install', '--silent', '-D', 'x']],
    ['--prefix web run dev -- --port 1', ['--prefix', 'web', 'run', 'dev', '--', '--port', '1']],
    ['run --ignore-scripts dev', ['run', '--ignore-scripts', 'dev']],
    ['t', ['test']],
    ['rm x', ['uninstall', 'x']],
    ['run dev --silent', ['run', 'dev', '--silent']],
    ['--loglevel error run dev', ['run', '--loglevel', 'error', 'dev']],
    ['test -s -- -s', ['test', '-s', '--', '-s']],
    ['run lint src test -- --fix', ['run', 'lint', 'src', 'test', '--', '--fix']],
    ['test unit', ['test', 'unit']],
    ['--silent --prefix web install', ['--prefix', 'web', 'install', '--silent']],
    ['--loglevel=error run --prefix=web dev', ['--prefix=web', 'run', '--loglevel=error', 'dev']],
    ['install x --prefix web', ['--prefix', 'web', 'install', 'x']],
    ['i --no-audit --prefix=web x', ['--prefix=web', 'install', '--no-audit', 'x']],
    ['uninstall x -C web', ['--prefix', 'web', 'uninstall', 'x']],
    ['install x -- --prefix web', ['install', 'x', '--', '--prefix', 'web']],
    ['--@acme:registry=http://a/ install', ['install', '--@acme:registry=http://a/']],
    ['--//a/:_authToken=t install', ['install', '--//a/:_authToken=t']],
    ['ci', ['ci']],
    ['ic', ['ci']],
    ['clean-install --ignore-scripts', ['ci', '--ignore-scripts']],
  ])('rifty: npm %s', (line, args) => {
    expect(routeNpm(line.split(' '))).toEqual({ by: 'rifty', args });
  });
  it.each([
    ['-v'],
    ['--version'],
    ['install --help'],
    ['update -h'],
    ['run'],
    ['run -s'],
    ['run dev --if-present'],
    ['run dev --port 1'],
    ['ls --all'],
    ['config get registry'],
    ['init -y'],
    ['create vite@latest'],
    ['audit'],
    ['ls -w packages/a'],
    ['init -w packages/a -y'],
    ['nope'],
    [''],
  ])('the original npm: npm %s', (line) => {
    expect(routeNpm(line.split(' ').filter(Boolean))).toEqual({ by: 'original' });
  });
  it.each([
    ['update', 'update'],
    ['up lodash', 'update'],
    ['ddp', 'dedupe'],
    ['prune', 'prune'],
    ['rb', 'rebuild'],
    ['ln', 'link'],
    ['audit fix --force', 'audit fix'],
    ['--json audit --force fix', 'audit fix'],
    ['it', 'install-test'],
  ])('a named refusal: npm %s', (line, command) => {
    expect(routeNpm(line.split(' '))).toMatchObject({ by: 'refusal', command });
  });
});
