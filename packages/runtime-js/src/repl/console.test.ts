import { afterEach, describe, expect, it } from 'vitest';
import nodeConsole from '../builtins/console.ts';
import { riftyProcess } from '../builtins/process.ts';
import { openCommandStdio } from '../internal/command-stdio.ts';
import { installConsole } from './console.ts';

// A reused no-COI realm runs each command as its own process over one process object
// (`openCommandStdio` + `installConsole` per command): Node gives each process a fresh global
// console, so a command's colours come from its own `process.stdout`, never an earlier command's.
describe('installConsole over a reused process object', () => {
  const restores: (() => void)[] = [];
  afterEach(() => {
    for (const restore of restores.splice(0).reverse()) restore();
  });

  const command = (): string[] => {
    openCommandStdio(undefined);
    const lines: string[] = [];
    restores.push(installConsole({ stdout: (t) => lines.push(t), stderr: (t) => lines.push(t) }));
    return lines;
  };

  it("decides by the command's own stdout", () => {
    const env = riftyProcess.env as Record<string, string | undefined>;
    const forced = env.FORCE_COLOR;
    Reflect.deleteProperty(env, 'FORCE_COLOR');
    restores.push(() => {
      if (forced !== undefined) env.FORCE_COLOR = forced;
    });

    const first = command();
    // The first program makes its stdout a TTY (Node: `isTTY` and no `getColorDepth` colours).
    (riftyProcess.stdout as { isTTY?: boolean }).isTTY = true;
    console.log(200);
    expect(first).toEqual(['\x1b[33m200\x1b[39m\n']);
    restores.pop()?.();

    const second = command();
    console.log(200);
    expect(second).toEqual(['200\n']);
  });
});

it('gives the page’s console Node’s `Console`, and takes it back', () => {
  const page = console as unknown as Record<PropertyKey, unknown>;
  const own = Object.getOwnPropertyDescriptor(page, 'Console');
  Reflect.deleteProperty(page, 'Console'); // a browser's console has none
  const before = Object.getOwnPropertyDescriptors(page);
  const outer = installConsole({ stdout: () => {}, stderr: () => {} });
  const lines: string[] = [];
  const inner = installConsole({ stdout: () => {}, stderr: () => {} });
  const { Console } = console;
  const made = new Console({ write: (text: string) => lines.push(text) } as never);
  made.log('x');
  const kinds = [console instanceof Console, made instanceof Console, {} instanceof Console];
  inner();
  const between = 'Console' in page;
  outer();
  const after = Object.getOwnPropertyDescriptors(page);
  if (own !== undefined) Object.defineProperty(page, 'Console', own);
  expect(lines).toEqual(['x\n']);
  expect(kinds).toEqual([true, true, false]);
  expect(between).toBe(true);
  expect(Reflect.ownKeys(after)).toEqual(Reflect.ownKeys(before));
  expect(after).toEqual(before);
});

it("the next program's console keeps its methods when one before changed `Console.prototype`", () => {
  const lines: string[] = [];
  const { Console } = nodeConsole;
  const { log } = Console.prototype;
  Console.prototype.log = () => {};
  const restore = installConsole({ stdout: (text) => lines.push(text), stderr: () => {} });
  console.log('x');
  console.group('g');
  restore();
  Console.prototype.log = log;
  expect(lines).toEqual(['x\n', 'g\n']);
});

// Without a sink of the host `process.stdout` writes through the console: a stream in the console's
// place that writes there is no circle, and its own stream put back takes the lines as before.
it('a stream in place of `_stdout` may write to process.stdout, and its own comes back', () => {
  const lines: string[] = [];
  const restore = installConsole({ stdout: (text) => lines.push(text), stderr: () => {} });
  const page = console as unknown as { _stdout: { write(text: string): unknown } };
  try {
    const own = page._stdout;
    page._stdout = { write: (text) => own.write(`own ${text}`) };
    console.log('one');
    page._stdout = own;
    console.log('two');
    riftyProcess.stdout.write('three');
  } finally {
    restore();
  }
  expect(lines).toEqual(['own one\n\n', 'two\n', 'three\n']);
});

it.each(['value', 'get'])(
  'is put in place and taken back over a `%s` on Object.prototype',
  (field) => {
    const lines: string[] = [];
    const shared = Object.prototype as unknown as Record<string, unknown>;
    const sink = { stdout: (text: string) => lines.push(text), stderr: () => {} };
    shared[field] = field === 'get' ? () => 1 : 1;
    try {
      const restore = installConsole(sink);
      console.log('x');
      restore();
    } finally {
      delete shared[field];
    }
    expect(lines).toEqual(['x\n']);
  },
);
