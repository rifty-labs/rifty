/** [[ … ]] expands only reached operands. Its right word can be a glob or arithmetic. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { ArithmeticError } from './arithmetic.ts';
import { optionOn, unknownBashVariable } from './bash-program.ts';
import { TestError } from './bash-test.ts';
import { bashNumber } from './bash-variables.ts';
import type { RunnerHost } from './builtin.ts';
import { conditionalPattern } from './conditional-pattern.ts';
import type { Expansion, Reading } from './expansion.ts';
import type { Condition } from './script-tree.ts';
import { Exit, Unassignable } from './shell-state.ts';
import { type TestContext, binary, unary } from './test-expression.ts';
import type { Xtrace } from './xtrace.ts';

interface Runs {
  readonly expansion: Expansion;
  readonly host: RunnerHost;
  readonly xtrace: Xtrace;
}

export async function condition(
  test: Condition,
  from: Reading,
  { expansion: expand, host, xtrace: trace }: Runs,
  report: (message: string) => void,
): Promise<number> {
  const { state, fds } = from;
  const context: TestContext = {
    bash: true,
    fs: host.fs,
    cwd: state.cwd,
    program: (path) => host.program(path),
    terminal: (fd) => fds.get(fd)?.tty === true,
    option: (name) => optionOn(name, state, state.bash),
    variable: (name) => {
      const value = expand.value(name, from);
      // A name bash keeps itself answers as its literal spelling does: refused, never unset.
      if (value === undefined && !state.gone(name) && unknownBashVariable(name, !state.bash))
        throw new NotImplementedError('shell.special-parameter', name);
      if (name === 'BASH_VERSINFO') throw new NotImplementedError('shell.array', name);
      return value !== undefined;
    },
  };
  /** `-v a[i]`: that element is set; `a[@]`: any. */
  async function has(name: string, sub: string): Promise<number> {
    state.checkArray(name);
    if (!state.has(name)) context.variable(name);
    const array = state.elements(name);
    if (sub === '@' || sub === '*') return Number(!array.size);
    // bash reads `-v a['1']` without its quotes.
    const unquoted = sub.replace(/'([^']*)'|"([^"]*)"/gu, '$1$2');
    const index = state.index(name, await expand.subscript(unquoted, from));
    if (index < 0n) report(`${name}: bad array subscript`);
    return Number(index < 0n || !array.has(index));
  }
  /** What is wrong in one test is told, and is that test's status alone. */
  const answer = (holds: () => boolean): number => {
    try {
      return Number(!holds());
    } catch (error) {
      if (error instanceof Unassignable) report(error.message);
      else if (error instanceof ArithmeticError && error.fatal) {
        report(error.message);
        throw new Exit(1, false);
      } else if (error instanceof ArithmeticError || error instanceof TestError)
        report(`[[: ${error.message}`);
      else throw error;
      return error instanceof TestError ? 2 : 1;
    }
  };
  async function run(node: Condition, inverted = false): Promise<number> {
    if (node.kind === 'not') return Number((await run(node.test, true)) === 0);
    if (node.kind === 'group') return run(node.test);
    if (node.kind !== 'test') {
      const status = await run(node.left);
      return (status === 0) === (node.kind === 'and') ? run(node.right) : status;
    }
    const { op, operand, right } = node;
    const sum = /^-(?:eq|ne|lt|le|gt|ge)$/u.test(op);
    // `$PPID -eq 1`: refused as in `((…))`, where rifty has no value it would count as 0.
    const reading: Reading = sum ? { ...from, sum } : from;
    const { value: left } = await expand.operandOf(operand, reading);
    const tell = (...parts: string[]) =>
      trace.line(`[[ ${inverted ? '! ' : ''}${parts.map((p) => p || "''").join(' ')} ]]`, from);
    if (!right) {
      if (state.xtrace) await tell(op, left);
      // bash: no variable has another name (`@`, `#`, `a-`); an element is refused as by `test`.
      // A number with blanks or a `+` is a positional parameter.
      const name = op === '-v' ? String(bashNumber(left) ?? left) : left;
      const element = op === '-v' && /^([a-zA-Z_]\w*)\[(.+)\]$/su.exec(name);
      if (element) return has(element[1]!, element[2]!);
      if (op === '-v' && !/^\w+$/u.test(name)) return 1;
      return answer(() => unary(op, name, context));
    }
    const { value, pattern } = await expand.operandOf(right, reading);
    if (op === '=' || op === '==' || op === '!=') {
      if (state.xtrace) await tell(left, op, pattern);
      return Number(conditionalPattern(left, pattern) === (op === '!='));
    }
    if (state.xtrace) await tell(left, op, value);
    return answer(() => {
      if (!sum) return binary(left, op, value, context);
      const [a, b] = [expand.integer(left, from), expand.integer(value, from)];
      return binary(String(a), op, String(b), context);
    });
  }
  return run(test);
}
