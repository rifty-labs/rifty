import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLine } from '../src/script-syntax.ts';
import { ScriptSyntaxError } from '../src/word-syntax.ts';

const linux = process.platform === 'linux';

// dash -n checks syntax without executing even the substitutions.
const valid = [
  'if (true) then (echo ok) elif (false) then (b) else (c) fi',
  'if a; then if b; then c; fi fi',
  'case x in x) (echo ok) esac',
  'case x in x) (echo ok) >out esac',
  'echo ${a\\\nb}',

  readFileSync(new URL('../../../node_modules/.bin/vitest', import.meta.url), 'utf8'),
  // npm 11.21.3 bin/node-gyp-bin/node-gyp
  '#!/usr/bin/env sh\nif [ "x$npm_config_node_gyp" = "x" ]; then\n  node "`dirname "$0"`/../../node_modules/node-gyp/bin/node-gyp.js" "$@"\nelse\n  "$npm_config_node_gyp" "$@"\nfi\n',
  'vite build', // create-vite 8.2.0
  `echo "Error: Benchmarks have been moved to '/benchmarks'" && exit 1`, // undici 7.30.1
  `node -e "console.log(JSON.stringify(require('node:module').builtinModules))" > ./lib/builtin-modules.json`, // validate-npm-package-name 7.0.2
  '',
  '# nothing\n',
  'echo then fi esac "if" \\| \\$a',
  "echo 'a\nb' # $(( ignored\n echo ok",
  'a=1 >f b=2 cmd "x$1" "$@" 2>&1',
  'if a; then b; elif c; then d; else e; fi',
  'case "$x" in (a|b) ;; *) if true; then echo x; fi; esac',
  'case x in esac',
  'case x in x) (echo a | cat) ;; esac',
  'a=$(case x in x) echo "$(pwd)";; esac)',
  'printf "%s" "$0" "${1}" "${10}" "$?" "$#" "$@"',
  'echo a &&\n# blank\nb || c |\n d',
  'echo $(echo hi;)',
  'echo $()',
  '>out',
  'if true\nthen (echo yes) >out\nfi 2>&1',
  'echo a\\\nb',
  'i\\\nf a; th\\\nen echo hi; fi',
  'echo a &\\\n& echo b',
  'echo $\\\n(pwd)',
  'echo "#$x" "" \'\'',
  "echo \"$(printf '%s' ')')\"",
];
const invalid = [
  'if a; then (x)>out fi',
  'foo bar () { :; }',
  'a=1 f() { :; }',
  '>out f() { :; }',
  '123() { :; }',
  '"f"() { :; }',
  'f()',
  'echo hi | ! cat',
  'echo 3>',
  'echo <<',
  'echo <<<word',

  'if true; then fi',
  'if true; then ok',
  'if a; b; fi',
  'if a; then b; else fi',
  'if a; then b; elif c; fi',
  'if ; then :; fi',
  'if a; then b fi',
  'then',
  'in',
  'esac',
  'case x x) a;; esac',
  'case x in a|) ;; esac',
  'case x in a) echo hi esac',
  'case x in a) echo hi;;',
  'case x in a) a; ; esac',
  'case x in a) echo x | ;; esac',
  'a &&',
  'echo a ||\n',
  'a |',
  'a | | b',
  'a ; ; b',
  '; a',
  'a && then',
  'echo >',
  'a > | cat',
  'a 2>&',
  'echo a;; b',
  '(',
  '()',
  '(a',
  'a)',
  '(a) b',
  'x=$(echo hi',
  'x=$(echo hi && )',
  'echo "oops',
  "echo 'oops",
  'echo `pwd',
  'echo `echo "x`',
  'echo "${missing"',
  'echo $(if true; then echo x)',
  'echo >\nfile',
  '(a) then',
  'if a; then b; fi fi',
  'echo > >x',
  'for i in a > b; do :; done',
  'for i',
  'for 1 in a; do :; done',
  'case x in ) ;; esac',
  'case x in a|',
  'while a; done',
  'while',
  '{ a',
  'x() ',
  'x(',
  'f-g() { :; }',
  'eval() { :; }',
  'x=( a b )',
  'echo $((1)',
  '! ! a',
  '&',
  'echo $(fi)',
  '\necho a\n\nfi\n',
  'echo "a\n\n',
  'if true; then\necho\n',
  '\n$(\n\nfi)',
];

/** What sh says of `source`: nothing when it is syntax. */
function rifty(source: string): string {
  try {
    parseLine(source, { dialect: 'sh' });
    return '';
  } catch (error) {
    if (!(error instanceof ScriptSyntaxError)) throw error;
    return `sh: ${error.line}: ${error.message}\n`;
  }
}
const dash = (source: string): string => {
  const { stderr, error } = spawnSync('/bin/dash', ['-n'], {
    input: source,
    encoding: 'utf8',
    argv0: 'sh',
  });
  if (error) throw error;
  return stderr;
};

describe.runIf(linux)('sh reads a file as dash', () => {
  it.each(valid.map((source) => [source.slice(0, 40), source]))('%j', (_, source) => {
    expect(dash(source)).toBe('');
    expect(rifty(source)).toBe('');
  });
  it.each(invalid.map((source) => [source]))("%j: no syntax, in dash's words", (source) => {
    const theirs = dash(source);
    expect(theirs).toMatch(/Syntax error/u);
    expect(rifty(source)).toBe(theirs);
  });
});
