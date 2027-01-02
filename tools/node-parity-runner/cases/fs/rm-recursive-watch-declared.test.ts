// What `fs/rm-recursive-watch` reads of Node's output: the one race its arming cannot remove, a poll's
// stat meeting `rmSync`'s unlink (`1>1 0` before `1>0 0`, #2348), and nothing else. rifty's output is
// compared as printed.
import { describe, expect, it } from 'vitest';
import {
  builtinPrograms,
  nodeFileVerdict,
} from '../../../../tests/browser-unit/fixtures/node-file-programs.ts';
import rmWatch from './rm-recursive-watch.case.ts';

const FORMS = ['rmSync', 'rm', 'promises.rm', 'rmdir'];
/** Node's usual output, with `column` as the `watchFile` column of `form`. */
const output = (form = '', column = '') =>
  FORMS.map(
    (f) => `${f} rename:x | rename:a,rename:b | ${f === form ? column : '1>0 0'} | keep\n`,
  ).join('');
const usual = output();
const race = '1>1 0,1>0 0';

describe('fs/rm-recursive-watch: Node output read as the usual', () => {
  it.each([
    ['usual', usual],
    ['rmSync met by a poll', output('rmSync', race)],
  ])('%s', (_, node) => expect(rmWatch.nodeDeclared(node)).toBe(usual));

  it.each([
    ...FORMS.slice(1).map((form) => [form, race]),
    ...['', '0>0 0', '1>1 0', '1>1 0,1>1 0,1>0 0', '1>0 0,1>1 0', '1>1 1,1>0 0'].map((column) => [
      'rmSync',
      column,
    ]),
  ])('%s with %j stays as printed', (form, column) => {
    const node = output(form, column);
    expect(rmWatch.nodeDeclared(node)).not.toBe(usual);
  });
});

describe.each(['no-COI', 'COI'] as const)('the %s row', (host) => {
  const program = builtinPrograms.find((p) => p.name === 'fs-rm-recursive-watch');
  const verdict = (node: string, rifty: string) => () => {
    if (program === undefined) throw new Error('no program fs-rm-recursive-watch');
    const outcome = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
    nodeFileVerdict(expect, host, {
      program,
      expected: outcome(program.nodeDeclared?.(node) ?? node),
      actual: outcome(rifty),
    });
  };
  it('passes the race from Node, in rmSync alone', () => {
    expect(verdict(output('rmSync', race), usual)).not.toThrow();
    expect(verdict(output('rm', race), usual)).toThrow('vs Node');
  });
  it('fails the race from rifty, Node racing or not', () => {
    const rifty = output('rmSync', race);
    expect(verdict(usual, rifty)).toThrow('vs Node');
    expect(verdict(rifty, rifty)).toThrow('vs Node');
  });
});
