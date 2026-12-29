import { describe, expect, it } from 'vitest';
import { classifyNodeInvocation } from './node-cli-invocation.ts';

const TERMINATED_SEPARATED_EVAL_SPELLINGS = [
  {
    option: '-e',
    print: false,
    sourceRequired: true,
    missing: 'node: -e requires an argument\n',
  },
  {
    option: '--eval',
    print: false,
    sourceRequired: true,
    missing: 'node: --eval requires an argument\n',
  },
  {
    option: '-pe',
    print: true,
    sourceRequired: true,
    missing: 'node: --eval requires an argument\n',
  },
  { option: '-p', print: true, sourceRequired: false, missing: '' },
  { option: '--print', print: true, sourceRequired: false, missing: '' },
  { option: '--print=ignored', print: true, sourceRequired: false, missing: '' },
  { option: '--print=not-the-source', print: true, sourceRequired: false, missing: '' },
  { option: '--print=', print: true, sourceRequired: false, missing: '' },
] as const;
const OPTIONAL_PRINT_SPELLINGS = [
  '-p',
  '--print',
  '--print=ignored',
  '--print=not-the-source',
  '--print=',
] as const;
const ACCEPTED_INPUT_TYPES = [
  '--input-type=commonjs',
  '--input-type=module',
  '--input-type=commonjs-typescript',
  '--input-type=module-typescript',
] as const;
const MANDATORY_EVAL_SOURCE_SPELLINGS = [
  { option: '-e', print: false, missing: 'node: -e requires an argument\n' },
  { option: '--eval', print: false, missing: 'node: --eval requires an argument\n' },
  { option: '-pe', print: true, missing: 'node: --eval requires an argument\n' },
] as const;
const INPUT_TYPE_MANDATORY_SOURCE_CASES = ACCEPTED_INPUT_TYPES.flatMap((inputType) =>
  MANDATORY_EVAL_SOURCE_SPELLINGS.map((spelling) => ({ inputType, ...spelling })),
);
const TERMINATED_EVAL_SOURCE_STATES = [
  { state: 'missing', source: undefined },
  { state: 'empty', source: '' },
  { state: 'nonempty', source: 'source' },
] as const;

function buildTerminatedClassifierCases(): readonly {
  readonly label: string;
  readonly args: readonly string[];
  readonly expected: unknown;
}[] {
  return TERMINATED_SEPARATED_EVAL_SPELLINGS.flatMap((spelling) =>
    TERMINATED_EVAL_SOURCE_STATES.map((sourceState) => {
      if (sourceState.source === undefined) {
        return {
          label: `${spelling.option} / missing`,
          args: [spelling.option, '--'],
          expected: spelling.sourceRequired
            ? { kind: 'usageError', message: spelling.missing }
            : {
                kind: 'eval',
                source: '',
                print: spelling.print,
                fromStdin: true,
                execArgv: [spelling.option],
                scriptArgs: [],
              },
        };
      }

      if (sourceState.source === '' && !spelling.sourceRequired) {
        return {
          label: `${spelling.option} / empty`,
          args: [spelling.option, '', '--', 'x'],
          expected: {
            kind: 'eval',
            source: '',
            print: spelling.print,
            fromStdin: true,
            execArgv: [spelling.option],
            scriptArgs: ['', '--', 'x'],
          },
        };
      }

      return {
        label: `${spelling.option} / ${sourceState.state}`,
        args: [spelling.option, sourceState.source, '--', 'x'],
        expected: {
          kind: 'eval',
          source: sourceState.source,
          print: spelling.print,
          execArgv: [spelling.option, sourceState.source],
          scriptArgs: ['x'],
        },
      };
    }),
  );
}

const badOption = (flag: string) => ({
  kind: 'usageError',
  message: `node: bad option: ${flag}\n`,
});

describe('classifyNodeInvocation', () => {
  it('-v / --version → version (not a /workspace/--version path)', () => {
    expect(classifyNodeInvocation(['-v'])).toEqual({ kind: 'version' });
    expect(classifyNodeInvocation(['--version'])).toEqual({ kind: 'version' });
  });

  it("Node's order, whatever the line's: a refusal, --run, --version, --completion-bash, --v8-options, --help", () => {
    const line = (...args: string[]) => classifyNodeInvocation(args);
    expect(line('--version', '--bogus')).toEqual(badOption('--bogus'));
    expect(line('--version', '--run', 'x', '--inspect-port=1', 'y', '--', '-a', '--')).toEqual({
      kind: 'eval',
      source: '',
      print: false,
      execArgv: ['--version', '--run', 'x', '--inspect-port=1'],
      scriptArgs: ['--', '-a', '--'],
    });
    expect(line('--run', 'x', 'y')).toMatchObject({ scriptArgs: [] });
    expect(line('--v8-options', '--completion-bash', '-v')).toEqual({ kind: 'version' });
    expect(() => line('--v8-options', '--completion-bash')).toThrow('--completion-bash');
    expect(line('-h', '--v8-options', '--import', './a.mjs')).toEqual({ kind: 'v8Options' });
    expect(() => line('--help', '--loader', './a.mjs')).toThrow('node.option.--loader');
    expect(line('-r', './a.js', '-h', 'b.js')).toMatchObject({
      kind: 'eval',
      execArgv: ['-r', './a.js', '-h'],
      scriptArgs: ['b.js'],
    });
    expect(line('--help', '--no-help', 'b.js')).toMatchObject({ kind: 'entry', arg: 'b.js' });
    expect(line('b.js', '--help')).toMatchObject({ kind: 'entry', scriptArgs: ['--help'] });
  });

  it('-e/--eval carry exact source, execArgv, terminator, and entryless script args', () => {
    expect(classifyNodeInvocation(['-e', 'console.log(1)'])).toEqual({
      kind: 'eval',
      source: 'console.log(1)',
      print: false,
      execArgv: ['-e', 'console.log(1)'],
      scriptArgs: [],
    });
    expect(classifyNodeInvocation(['--eval', 'x', '--', 'alpha', 'two words'])).toEqual({
      kind: 'eval',
      source: 'x',
      print: false,
      execArgv: ['--eval', 'x'],
      scriptArgs: ['alpha', 'two words'],
    });
  });

  // Node 24.16.0: `node -e 'console.log(process.argv.slice(1))' --nope` → `node: bad option: --nope`,
  // exit 9; `… a --nope` → ['a', '--nope']; `… -` → ['-'].
  it('an option after the eval source is still an option, up to `--` or a non-option', () => {
    for (const lead of [['-e', 'x'], ['--eval', 'x'], ['-pe', 'x'], ['--eval=x'], ['-p', 'x']]) {
      expect(classifyNodeInvocation([...lead, '--nope', 'a'])).toEqual(badOption('--nope'));
      expect(classifyNodeInvocation([...lead, 'a', '--nope'])).toMatchObject({
        kind: 'eval',
        scriptArgs: ['a', '--nope'],
      });
      expect(classifyNodeInvocation([...lead, '-'])).toMatchObject({
        kind: 'eval',
        scriptArgs: ['-'],
      });
    }
  });

  it('--eval=SRC keeps the original single-token execArgv spelling', () => {
    expect(classifyNodeInvocation(['--eval=1+1'])).toEqual({
      kind: 'eval',
      source: '1+1',
      print: false,
      execArgv: ['--eval=1+1'],
      scriptArgs: [],
    });
  });

  it('-p/--print consume the next source and retain exact execArgv', () => {
    expect(classifyNodeInvocation(['-p', '1+1'])).toEqual({
      kind: 'eval',
      source: '1+1',
      print: true,
      execArgv: ['-p', '1+1'],
      scriptArgs: [],
    });
    expect(classifyNodeInvocation(['--print', 'process.platform', 'alpha'])).toEqual({
      kind: 'eval',
      source: 'process.platform',
      print: true,
      execArgv: ['--print', 'process.platform'],
      scriptArgs: ['alpha'],
    });
  });

  it.each(buildTerminatedClassifierCases())(
    '$label crosses eval source state with the immediate terminator',
    ({ args, expected }) => {
      expect(classifyNodeInvocation(args)).toEqual(expected);
    },
  );

  it('attached --eval= source consumes an immediate terminator too', () => {
    expect(classifyNodeInvocation(['--eval=source', '--', 'alpha', 'two words', '-x'])).toEqual({
      kind: 'eval',
      source: 'source',
      print: false,
      execArgv: ['--eval=source'],
      scriptArgs: ['alpha', 'two words', '-x'],
    });
  });

  it.each([
    { option: '-e', print: false, missing: 'node: -e requires an argument\n' },
    { option: '--eval', print: false, missing: 'node: --eval requires an argument\n' },
    { option: '-pe', print: true, missing: 'node: --eval requires an argument\n' },
  ] as const)('$option distinguishes a separated empty source from absence', (testCase) => {
    expect([
      classifyNodeInvocation([testCase.option]),
      classifyNodeInvocation([testCase.option, '']),
    ]).toEqual([
      { kind: 'usageError', message: testCase.missing },
      {
        kind: 'eval',
        source: '',
        print: testCase.print,
        execArgv: [testCase.option, ''],
        scriptArgs: [],
      },
    ]);
  });

  it.each(['-p', '--print', '--print=ignored', '--print=not-the-source', '--print='] as const)(
    '%s keeps a separated empty token in argv, unlike absent source',
    (option) => {
      expect([classifyNodeInvocation([option]), classifyNodeInvocation([option, ''])]).toEqual([
        {
          kind: 'eval',
          source: '',
          print: true,
          fromStdin: true,
          execArgv: [option],
          scriptArgs: [],
        },
        {
          kind: 'eval',
          source: '',
          print: true,
          fromStdin: true,
          execArgv: [option],
          scriptArgs: [''],
        },
      ]);
    },
  );

  it.each(['-p', '--print', '--print=ignored', '--print=not-the-source', '--print='] as const)(
    '%s distinguishes an empty post-terminator token from the program transition',
    (option) => {
      expect(
        classifyNodeInvocation([option, '--', '', 'alpha', '-x']),
        'empty first token keeps entryless eval',
      ).toEqual({
        kind: 'eval',
        source: '',
        print: true,
        fromStdin: true,
        execArgv: [option],
        scriptArgs: ['', 'alpha', '-x'],
      });
      expect(
        classifyNodeInvocation([option, '--', 'entry.cjs', 'alpha', '-x']),
        'non-empty first token is the program, which `-p` leaves alone',
      ).toEqual({
        kind: 'entry',
        arg: 'entry.cjs',
        scriptArgs: ['alpha', '-x'],
        execArgv: [option],
      });
    },
  );

  it.each(['--print=ignored', '--print=not-the-source', '--print='] as const)(
    '%s ignores its RHS, preserves the exact spelling, and takes source from the next argument',
    (option) => {
      expect(classifyNodeInvocation([option, 'process.platform', 'alpha'])).toEqual({
        kind: 'eval',
        source: 'process.platform',
        print: true,
        execArgv: [option, 'process.platform'],
        scriptArgs: ['alpha'],
      });
      expect(classifyNodeInvocation([option])).toEqual({
        kind: 'eval',
        source: '',
        print: true,
        fromStdin: true,
        execArgv: [option],
        scriptArgs: [],
      });
    },
  );

  // Node 24.16.0: `-p -e 1+2` → 3; `-p --no-warnings 7` → 7 is the entry; `echo 9 | node -p - 3` → 9.
  it('-p takes no option as its source', () => {
    expect(classifyNodeInvocation(['-p', '-e', '1+2', 'a'])).toEqual({
      kind: 'eval',
      source: '1+2',
      print: true,
      execArgv: ['-p', '-e', '1+2'],
      scriptArgs: ['a'],
    });
    expect(classifyNodeInvocation(['-p', '--no-warnings', '7'])).toEqual({
      kind: 'entry',
      arg: '7',
      scriptArgs: [],
      execArgv: ['-p', '--no-warnings'],
    });
    // Node 24.16.0: `node --input-type=commonjs -p --no-such-option` → bad option, exit 9.
    expect(classifyNodeInvocation(['--input-type=commonjs', '-p', '--no-such-option'])).toEqual(
      badOption('--no-such-option'),
    );
    expect(classifyNodeInvocation(['-p', '-', '3'])).toEqual({
      kind: 'eval',
      source: '',
      print: true,
      fromStdin: true,
      execArgv: ['-p'],
      scriptArgs: ['-', '3'],
    });
  });

  it('-pe is accepted but the reversed -ep spelling is not', () => {
    expect(classifyNodeInvocation(['-pe', '1+1', 'alpha'])).toEqual({
      kind: 'eval',
      source: '1+1',
      print: true,
      execArgv: ['-pe', '1+1'],
      scriptArgs: ['alpha'],
    });
    expect(classifyNodeInvocation(['-ep', '1+1'])).toEqual(badOption('-ep'));
  });

  it('bare -p/--print read the program from stdin (Node) and preserve the lone option', () => {
    expect(classifyNodeInvocation(['-p'])).toEqual({
      kind: 'eval',
      source: '',
      print: true,
      fromStdin: true,
      execArgv: ['-p'],
      scriptArgs: [],
    });
    expect(classifyNodeInvocation(['--print'])).toEqual({
      kind: 'eval',
      source: '',
      print: true,
      fromStdin: true,
      execArgv: ['--print'],
      scriptArgs: [],
    });
  });

  it('an option Node does not know is its usage error; one rifty cannot deliver is named', () => {
    expect(classifyNodeInvocation(['--frobnicate', 'main.js'])).toEqual(badOption('--frobnicate'));
    for (const option of ['-i', '--inspect-brk', '--loader=./hook.mjs']) {
      expect(() => classifyNodeInvocation([option, 'main.js'])).toThrow(
        `node.option.${option === '-i' ? '-i' : option.split('=')[0]}`,
      );
    }
  });

  it('gives a watcher its program as typed; refuses what is not watched, and Node’s conflicts', () => {
    expect(classifyNodeInvocation(['--watch', './a.js', 'x'])).toEqual({
      kind: 'entry',
      arg: './a.js',
      scriptArgs: ['x'],
      execArgv: ['--watch', '--', './a.js'],
    });
    for (const line of [['--watch-path=src'], ['--watch-path', 'src']])
      expect(classifyNodeInvocation([...line, 'a.js'])).toEqual({
        kind: 'entry',
        arg: 'a.js',
        scriptArgs: [],
        execArgv: [...line, '--', 'a.js'],
      });
    for (const line of [['--watch'], ['--watch', 'a.test.js']])
      expect(() => classifyNodeInvocation(['--test', ...line])).toThrow(
        'Not implemented: node.option.--watch (node --test --watch)',
      );
    // Node names each conflict at once, of `--watch` the first.
    expect(classifyNodeInvocation(['--watch', '--check', '-i', 'a.js'])).toEqual({
      kind: 'usageError',
      message: 'node: either --watch or --check can be used, not both\n',
    });
    expect(classifyNodeInvocation(['--test', '--watch-path=.', '-i'])).toEqual({
      kind: 'usageError',
      message:
        'node: either --test or --interactive can be used, not both\n' +
        'node: --watch-path cannot be used in combination with --test\n' +
        'node: either --watch or --interactive can be used, not both\n',
    });
    expect(() => classifyNodeInvocation(['--watch'])).toThrow(
      'node --watch without a program file',
    );
    for (const beside of ['--check', '--interactive'])
      expect(classifyNodeInvocation(['--watch', beside, 'a.js'])).toEqual({
        kind: 'usageError',
        message: `node: either --watch or ${beside} can be used, not both\n`,
      });
  });

  it.each([
    [
      ['-r', 'preload.cjs'],
      ['-r', 'preload.cjs', 'entry.cjs', 'x'],
    ],
    [
      ['--require', 'preload.cjs'],
      ['--require', 'preload.cjs', 'entry.cjs', 'x'],
    ],
    [['--require=preload.cjs'], ['--require=preload.cjs', 'entry.cjs', 'x']],
    [
      ['-C', 'dev', '-r', 'p.cjs'],
      ['-C', 'dev', '-r', 'p.cjs', 'entry.cjs', 'x'],
    ],
    [
      ['--env-file=.env', '--no-warnings', '--max-old-space-size=4096'],
      ['--env-file=.env', '--no-warnings', '--max-old-space-size=4096', 'entry.cjs', 'x'],
    ],
    [
      ['--check', '-r', ''],
      ['--check', '-r', '', 'entry.cjs', 'x'],
    ],
    [
      ['--experimental-import-meta-resolve'],
      ['--experimental-import-meta-resolve', 'entry.cjs', 'x'],
    ],
  ])('carries launch startup options %j before a program entry', (execArgv, args) => {
    expect(classifyNodeInvocation(args)).toEqual({
      kind: 'entry',
      arg: 'entry.cjs',
      scriptArgs: ['x'],
      execArgv,
    });
  });

  it('takes the entry after a `--` terminator', () => {
    expect(classifyNodeInvocation(['--', '-dash.js', 'a'])).toEqual({
      kind: 'entry',
      arg: '-dash.js',
      scriptArgs: ['a'],
    });
  });

  it.each([
    { args: ['-r'], option: '-r' },
    { args: ['--require'], option: '--require' },
    { args: ['--import'], option: '--import' },
  ] as const)(
    '$option preserves Node usage when its preload value is omitted',
    ({ args, option }) => {
      expect(classifyNodeInvocation(args)).toEqual({
        kind: 'usageError',
        message: `node: ${option} requires an argument\n`,
      });
    },
  );

  it.each(['--require=', '--import='] as const)(
    '%s preserves Node usage for an empty long-equals preload value',
    (option) => {
      expect(classifyNodeInvocation([option, '-p', '1'])).toEqual({
        kind: 'usageError',
        message: `node: ${option} requires an argument\n`,
      });
    },
  );

  it('preserves explicit CommonJS input type in eval identity and argv', () => {
    expect(classifyNodeInvocation(['--input-type=commonjs', '-e', '1', '--', 'alpha'])).toEqual({
      kind: 'eval',
      source: '1',
      print: false,
      execArgv: ['--input-type=commonjs', '-e', '1'],
      scriptArgs: ['alpha'],
    });
    expect(classifyNodeInvocation(['--input-type=commonjs', '--eval=2', '--', 'beta'])).toEqual({
      kind: 'eval',
      source: '2',
      print: false,
      execArgv: ['--input-type=commonjs', '--eval=2'],
      scriptArgs: ['beta'],
    });
    expect(classifyNodeInvocation(['--input-type=commonjs', '-p'])).toEqual({
      kind: 'eval',
      source: '',
      print: true,
      fromStdin: true,
      execArgv: ['--input-type=commonjs', '-p'],
      scriptArgs: [],
    });
    expect(classifyNodeInvocation(['--input-type=commonjs', '-p', '--', '', 'gamma'])).toEqual({
      kind: 'eval',
      source: '',
      print: true,
      fromStdin: true,
      execArgv: ['--input-type=commonjs', '-p'],
      scriptArgs: ['', 'gamma'],
    });
  });

  it.each(INPUT_TYPE_MANDATORY_SOURCE_CASES)(
    '$inputType $option preserves missing-source usage before context selection',
    ({ inputType, option, missing }) => {
      expect(classifyNodeInvocation([inputType, option])).toEqual({
        kind: 'usageError',
        message: missing,
      });
    },
  );

  it.each(ACCEPTED_INPUT_TYPES)(
    '%s preserves empty attached --eval= usage before context selection',
    (inputType) => {
      expect(classifyNodeInvocation([inputType, '--eval='])).toEqual({
        kind: 'usageError',
        message: 'node: --eval= requires an argument\n',
      });
    },
  );

  it.each(INPUT_TYPE_MANDATORY_SOURCE_CASES)(
    '$inputType $option treats an immediate terminator as a missing mandatory source',
    ({ inputType, option, missing }) => {
      expect(classifyNodeInvocation([inputType, option, '--'])).toEqual({
        kind: 'usageError',
        message: missing,
      });
    },
  );

  // What the type does with the source (`--print` of a module, TypeScript) is the child's to say.
  it.each(ACCEPTED_INPUT_TYPES)('%s goes with the eval to its child', (inputType) => {
    for (const { option, print } of MANDATORY_EVAL_SOURCE_SPELLINGS)
      for (const source of ['', '1'])
        expect(classifyNodeInvocation([inputType, option, source])).toEqual({
          kind: 'eval',
          source,
          print,
          execArgv: [inputType, option, source],
          scriptArgs: [],
        });
    for (const option of OPTIONAL_PRINT_SPELLINGS)
      expect(classifyNodeInvocation([inputType, option, '--', 'entry.cjs'])).toEqual({
        kind: 'entry',
        arg: 'entry.cjs',
        scriptArgs: [],
        execArgv: [inputType, option],
      });
  });

  it('missing/empty eval source stays loud', () => {
    expect(classifyNodeInvocation(['-e'])).toEqual({
      kind: 'usageError',
      message: 'node: -e requires an argument\n',
    });
    expect(classifyNodeInvocation(['--eval'])).toEqual({
      kind: 'usageError',
      message: 'node: --eval requires an argument\n',
    });
    expect(classifyNodeInvocation(['--eval='])).toEqual({
      kind: 'usageError',
      message: 'node: --eval= requires an argument\n',
    });
    expect(classifyNodeInvocation(['-pe'])).toEqual({
      kind: 'usageError',
      message: 'node: --eval requires an argument\n',
    });
  });

  it('every attached short eval/print source spelling stays a bad option', () => {
    for (const flag of [
      '-eSRC',
      '-e=SRC',
      '-pSRC',
      '-p=SRC',
      '-peSRC',
      '-pe=SRC',
      '-epSRC',
      '-ep=SRC',
    ]) {
      expect(classifyNodeInvocation([flag])).toEqual(badOption(flag));
    }
  });

  it('a non-flag path → entry (today behavior preserved)', () => {
    expect(classifyNodeInvocation(['app.js', '--port', '3000'])).toEqual({
      kind: 'entry',
      arg: 'app.js',
      scriptArgs: ['--port', '3000'],
    });
  });

  // process.argv.slice(1) and process.execArgv: parity `child_process/node-stdin-program`.
  it.each([
    [[], [], []],
    [[''], [], ['']],
    [['-', 'a', '--b'], [], ['-', 'a', '--b']],
    [['--'], [], []],
    [['--', '-', 'a'], [], ['-', 'a']],
    [['--input-type=module'], ['--input-type=module'], []],
    [['--input-type=commonjs', '-', 'a'], ['--input-type=commonjs'], ['-', 'a']],
    [
      ['--input-type', 'module', '--', '-', 'a'],
      ['--input-type', 'module'],
      ['-', 'a'],
    ],
  ])('no file: the program is on stdin: %j', (args, execArgv, scriptArgs) => {
    expect(classifyNodeInvocation(args)).toEqual({
      kind: 'eval',
      source: '',
      print: false,
      fromStdin: true,
      execArgv,
      scriptArgs,
    });
  });

  // Node 24.16.0: the option is read anywhere before the script args, the last one wins.
  it.each([
    [['-e', '1', '--input-type=module', 'a'], 3, ['a']],
    [['--eval=1', '--input-type', 'module', '--', 'a'], 3, ['a']],
    [['--input-type=module', '-e', '1', '--input-type=commonjs'], 4, []],
    [['-e', '', '--input-type=module'], 3, []],
    [['-e', '1', '--', '--input-type=module'], 2, ['--input-type=module']],
    [['--input-type=foo', '--input-type=commonjs', '-'], 2, ['-']],
  ])('--input-type among the options: %j', (args, options, scriptArgs) => {
    expect(classifyNodeInvocation(args)).toMatchObject({
      kind: 'eval',
      execArgv: args.slice(0, options),
      scriptArgs,
    });
  });

  it.each([
    [['--input-type'], '--input-type requires an argument'],
    [['-e', '--input-type=module'], '-e requires an argument'],
    [['-e', '--input-type=module', '7'], '-e requires an argument'],
    [['--input-type='], '--input-type= requires an argument'],
    [['--input-type', '-e', '1'], '--input-type requires an argument'],
    [
      ['--input-type=foo', '-'],
      '--input-type must be "module","commonjs", "module-typescript" or "commonjs-typescript"',
    ],
  ])('--input-type usage: %j', (args, message) => {
    expect(classifyNodeInvocation(args)).toEqual({
      kind: 'usageError',
      message: `node: ${message}\n`,
    });
  });

  // Node takes the word for a file, not for the source of `-p`.
  it.each([
    [['-p', '--input-type=commonjs', '6*7']],
    [['--print', '--input-type', 'commonjs', 'dep.cjs']],
  ])('a print option and a file after --input-type: %j', (args) => {
    expect(classifyNodeInvocation(args)).toEqual({
      kind: 'entry',
      arg: args.at(-1),
      scriptArgs: [],
      execArgv: args.slice(0, -1),
    });
  });
});
