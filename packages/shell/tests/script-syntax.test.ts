import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseScript } from '../src/script-syntax.ts';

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
];
describe.each([
  [true, valid],
  [false, invalid],
] as const)('sh syntax accepted = %s', (accepted, programs) => {
  for (const [i, source] of programs.entries()) {
    it(`program ${i} ${source.slice(0, 40)}`, () => {
      if (process.platform === 'linux') {
        const oracle = spawnSync('/bin/dash', ['-n'], { input: source, encoding: 'utf8' });
        expect(oracle.status, oracle.stderr).toBe(accepted ? 0 : 2);
      }
      if (accepted) expect(() => parseScript(source)).not.toThrow();
      else expect(() => parseScript(source)).toThrow(/shell\.script\.syntax/);
    });
  }
});
it('preserves quote boundaries, substitutions, assignment prefixes and fd order', () => {
  const tree = parseScript('x=1 echo "$@" \'$@\' $(pwd) 2>&1 >out && echo done');
  expect(tree).toMatchObject([
    {
      stages: [
        {
          kind: 'simple',
          assignments: [{ raw: 'x=1' }],
          words: [
            { raw: 'echo' },
            { parts: [{ kind: 'parameter', name: '@', quoted: true }] },
            { parts: [{ kind: 'literal', text: '$@', quoted: true }] },
            {
              parts: [{ kind: 'substitution', body: [{ stages: [{ words: [{ raw: 'pwd' }] }] }] }],
            },
          ],
          redirects: [
            { fd: 2, op: '>&', target: { raw: '1' } },
            { fd: 1, op: '>', target: { raw: 'out' } },
          ],
        },
      ],
    },
    { join: '&&' },
  ]);
});
it.each([
  ['echo ${x:-alt}', 'parameter'],
  ['for x in a; do :; done', 'for'],
  ['f(\\\n) { :; }', 'function'],
  ['echo $(\\\n(1+2))', 'arithmetic'],
  ['f() { :; }', 'function'],
  ['f ( ) { :; }', 'function'],
  ['cmd &', 'background'],
  ['cmd 3>file', 'fd'],
  ['cmd <&0', 'fd'],
  ['trap : INT', 'builtin'],
  ['echo $!', 'parameter'],
  ['echo $(echo $((1+1)))', 'arithmetic'],
])('names unsupported %s', (source, feature) => {
  expect(() => parseScript(source)).toThrow(`shell.script.${feature}`);
});
