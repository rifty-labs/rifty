/** [[ … ]] expands only reached operands. Its right word can be a glob or arithmetic. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { ArithmeticError } from './arithmetic.ts';
import { unknownBashVariable } from './bash-program.ts';
import { TestError } from './bash-test.ts';
import { type Flag, SET_NAMES } from './builtin-options.ts';
import type { RunnerHost } from './builtin.ts';
import { conditionalPattern } from './conditional-pattern.ts';
import type { Expansion, Reading } from './expansion.ts';
import type { Condition } from './script-tree.ts';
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
    option: (name) =>
      SET_NAMES.has(name)
        ? state[name as Flag]
        : ['braceexpand', 'hashall', 'interactive-comments'].includes(name),
    variable: (name) => {
      const value = expand.value(name, from);
      // A name bash keeps itself answers as its literal spelling does: refused, never unset.
      if (value === undefined && unknownBashVariable(name))
        throw new NotImplementedError('shell.special-parameter', name);
      if (name === 'BASH_VERSINFO') throw new NotImplementedError('shell.array', name);
      return value !== undefined;
    },
  };
  async function run(node: Condition, inverted = false): Promise<number> {
    if (node.kind === 'not') {
      const status = await run(node.test, !inverted);
      return status === 2 ? 2 : 1 - status;
    }
    if (node.kind !== 'test') {
      const status = await run(node.left);
      return status === (node.kind === 'and' ? 0 : 1) ? run(node.right) : status;
    }
    const { op, operand, right } = node;
    const left = await expand.text(operand, from);
    const tell = (...parts: string[]) =>
      trace.line(`[[ ${inverted ? '! ' : ''}${parts.map((p) => p || "''").join(' ')} ]]`, from);
    if (!right) {
      if (state.xtrace) await tell(op, left);
      // bash: no variable has another name (`@`, `#`, `a-`); an element is refused as by `test`.
      if (op === '-v' && !/^(?:\w+|[a-zA-Z_]\w*\[.*)$/su.test(left)) return 1;
      return Number(!unary(op, left, context));
    }
    if (op === '=' || op === '==' || op === '!=') {
      const pattern = await expand.conditionGlob(right, from);
      if (state.xtrace) await tell(left, op, pattern.replace(/\\([^*?[\]\\])/gu, '$1'));
      return Number(conditionalPattern(left, pattern) === (op === '!='));
    }
    const other = await expand.text(right, from);
    if (state.xtrace) await tell(left, op, other);
    if (/^-(eq|ne|lt|le|gt|ge)$/u.test(op)) {
      const a = expand.integer(left, from);
      const b = expand.integer(other, from);
      return Number(!binary(String(a), op, String(b), context));
    }
    return Number(!binary(left, op, other, context));
  }
  try {
    return await run(test);
  } catch (error) {
    if (!(error instanceof ArithmeticError || error instanceof TestError)) throw error;
    report(`[[: ${error.message}`);
    return 1;
  }
}
