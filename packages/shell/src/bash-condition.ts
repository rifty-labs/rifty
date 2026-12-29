/** [[ … ]] expands only reached operands. Its right word can be a glob, an ERE or arithmetic. */
import { ArithmeticError } from './arithmetic.ts';
import { TestError } from './bash-test.ts';
import { type Flag, SET_NAMES } from './builtin-options.ts';
import type { RunnerHost } from './builtin.ts';
import { PatternError, parsePattern } from './commands/_posix-regex.ts';
import { captureMatch } from './commands/_regex-match.ts';
import { conditionalPattern } from './conditional-pattern.ts';
import type { Expansion, Reading } from './expansion.ts';
import type { Condition } from './script-tree.ts';
import { type TestContext, binary, unary } from './test-expression.ts';
import type { Xtrace } from './xtrace.ts';

export async function condition(
  test: Condition,
  expand: Expansion,
  from: Reading,
  host: RunnerHost,
  report: (message: string) => void,
  trace: Xtrace,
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
    variable: (name) => expand.value(name, from) !== undefined,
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
      if (op === '-v') {
        const m = /^([a-zA-Z_]\w*)\[(.+)\]$/su.exec(left);
        if (m) {
          const array = state.elements(m[1]!);
          if (m[2] === '@' || m[2] === '*') return Number(!array.size);
          return Number(!array.has(state.index(m[1]!, expand.integer(m[2]!, from))));
        }
      }
      return Number(!unary(op, left, context));
    }
    if (op === '=' || op === '==' || op === '!=') {
      const pattern = await expand.conditionGlob(right, from);
      if (state.xtrace) await tell(left, op, pattern.replace(/\\([^*?[\]\\])/gu, '$1'));
      return Number(conditionalPattern(left, pattern) === (op === '!='));
    }
    if (op === '=~') {
      const pattern = await expand.regex(right, from);
      if (state.xtrace) await tell(left, op, pattern);
      try {
        const values = captureMatch(parsePattern(pattern, true, false, true).node, left);
        state.setArray('BASH_REMATCH', new Map(values?.map((s, i) => [BigInt(i), s])));
        return values ? 0 : 1;
      } catch (error) {
        if (!(error instanceof PatternError)) throw error;
        report(`[[: invalid regular expression \`${pattern}': ${error.message}`);
        return 2;
      }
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
