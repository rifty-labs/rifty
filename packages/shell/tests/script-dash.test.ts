import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseScript } from '../src/script-syntax.ts';

const continuation = '\\\n';

function dash(source: string, run = false) {
  const result = spawnSync('/bin/dash', run ? [] : ['-n'], { input: source, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function compare(source: string, feature?: string) {
  const { status, stderr } = dash(source);
  if (status === 2) expect(() => parseScript(source), source).toThrow('shell.script.syntax');
  else {
    expect(status, stderr).toBe(0);
    if (feature) expect(() => parseScript(source), source).toThrow(`shell.script.${feature}`);
    else expect(() => parseScript(source), source).not.toThrow();
  }
}

function simple(source: string) {
  const cmd = parseScript(source)[0]?.stages[0];
  if (cmd?.kind !== 'simple') throw new Error(source);
  return cmd;
}

describe.runIf(process.platform === 'linux')('generated dash differential', () => {
  // Only run controlled commands. Grammar mutations go to dash -n.
  for (const digits of ['0', '1', '2', '00', '01', '02', '10', '123']) {
    it(`redirect prefix ${digits}`, () => {
      for (const prefix of [digits, digits.split('').join(continuation) + continuation]) {
        const source = `echo x ${prefix}>&1`;
        const oracle = dash(source, true);
        expect(oracle.status, oracle.stderr).toBe(0);
        const command = simple(source);
        expect(command.words.slice(1).map((word) => word.raw)).toEqual(
          oracle.stdout.trim().split(' '),
        );
        expect(command.redirects[0]?.fd).toBe(digits.length === 1 ? Number(digits) : 1);
        for (const op of ['>', '>>', '<']) {
          compare(`if false; then (echo ok) ${prefix}${op}out; fi`);
          compare(`echo ok ${prefix}${op}`);
        }
      }
    });
  }

  for (const n of [0, 1, 2]) {
    const splice = continuation.repeat(n);
    it(`${n} continuations at quote, substitution and operator boundaries`, () => {
      for (const quote of ["'", '"']) {
        const arg = quote + splice + quote;
        const oracle = dash(`set -- ${arg}; printf '%s:%s' "$#" "$1"`, true);
        expect(oracle.status, oracle.stderr).toBe(0);
        const word = simple(`echo ${arg}`).words[1]!;
        expect(word.parts).toEqual([
          { kind: 'literal', text: oracle.stdout.slice(2), quoted: true },
        ]);
        expect(oracle.stdout.slice(0, 2)).toBe('1:');
        expect(word.raw).toBe(quote === "'" ? arg : '""');
      }
      compare(`echo \${a${splice}b}`);
      compare(`echo $(${splice}(1+2))`, 'arithmetic');
      for (const op of ['&', '|', '>']) compare(`a ${op}${splice}${op} b`);
    });
    it(`function headers with ${n} continuations`, () => {
      for (const name of ['f', 'x=1 f', '>file f', '"f"', '1f', 'a b'])
        for (const body of ['{ :; }', '', '! true'])
          compare(`${name}(${splice}) ${body}`, 'function');
    });
  }

  for (const family of [
    'if then elif else fi case in esac do done for while until { } !',
    'break continue eval exec exit export local readonly return set shift times trap unset',
    'echo printf command read test true false normal_name',
  ]) {
    it(`function names starting with ${family.split(' ')[0]}`, () => {
      for (const name of family.split(' '))
        for (const space of ['', ' ', continuation])
          compare(`${name}${space}() { :; }`, 'function');
    });
  }

  for (const compound of ['(a)', 'if a; then b; fi', 'case x in esac']) {
    it(`terminators after ${compound}`, () => {
      for (const suffix of ['', ' >out', ' 2>&1'])
        for (const separator of [' ', '; ', '\n']) {
          const part = compound + suffix + separator;
          compare(`if ${part}then b; fi`);
          compare(`if a; then ${part}else c; fi`);
          compare(`case x in *) ${part}esac`);
        }
    });
  }

  for (const prefix of ['', 'command ', 'command -p ', 'command -- ', 'command command -pp -- ']) {
    it(`distinguishes invocation from queries after "${prefix}"`, () => {
      for (const [name, args] of [
        ['trap', "'echo ok' EXIT"],
        ['eval', "'echo ok'"],
      ]) {
        const source = `${prefix}"${name}" ${args}`;
        const oracle = dash(source, true);
        expect(oracle.status, oracle.stderr).toBe(0);
        expect(oracle.stdout).toBe('ok\n');
        for (const nested of [
          `if false; then ${source}; fi`,
          `v=$(${source})`,
          `echo \`${source}\``,
        ])
          compare(nested, 'builtin');
        for (const query of ['-v', '-V']) compare(`${prefix}command ${query} ${name}`);
      }
    });
  }
});
