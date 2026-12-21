import { describe, expect, it } from 'vitest';
import { EventEmitter } from '../../../packages/runtime-js/src/builtins/events.ts';
import { loadBuiltin } from '../../../packages/runtime-js/src/builtins/index.ts';

/** node:readline = Node 24.16.0 lib generated from source; oracle: parity `readline/*`. */
const readline = loadBuiltin('node:readline') as unknown as typeof import('node:readline');

function capture(): { stream: { write(chunk: string): boolean }; out: () => string } {
  let out = '';
  return {
    stream: {
      write(chunk: string): boolean {
        out += chunk;
        return true;
      },
    },
    out: () => out,
  };
}

function input(): EventEmitter & {
  setEncoding(encoding: string): void;
  resume(): void;
  pause(): void;
} {
  const stream = new EventEmitter() as EventEmitter & {
    setEncoding(encoding: string): void;
    resume(): void;
    pause(): void;
  };
  stream.setEncoding = () => {};
  stream.resume = () => {};
  stream.pause = () => {};
  return stream;
}

describe('node:readline (generated from Node lib)', () => {
  it('imports without throwing and exposes expected methods', () => {
    expect(readline).toBeDefined();
    expect(typeof readline.createInterface).toBe('function');
    expect(typeof readline.cursorTo).toBe('function');
    expect(typeof readline.moveCursor).toBe('function');
    expect(typeof readline.clearLine).toBe('function');
    expect(typeof readline.clearScreenDown).toBe('function');
    expect(typeof readline.emitKeypressEvents).toBe('function');
  });

  it('createInterface emits line and close events from a line-oriented input stream', () => {
    const source = input();
    const rl = readline.createInterface({ input: source }) as unknown as EventEmitter & {
      close(): void;
    };
    const lines: string[] = [];
    let closeCount = 0;
    rl.on('line', (line) => lines.push(line as string));
    rl.on('close', () => {
      closeCount += 1;
    });

    source.emit('data', 'one\ntwo\r\npartial');
    source.emit('data', ' tail\n');
    source.emit('end');
    rl.close();

    expect(lines).toEqual(['one', 'two', 'partial tail']);
    expect(closeCount).toBe(1);
  });

  it('question writes the prompt and resolves with the next input line', () => {
    const source = input();
    const { stream, out } = capture();
    const rl = readline.createInterface({ input: source, output: stream }) as unknown as {
      question(prompt: string, cb: (answer: string) => void): void;
    };
    const answers: string[] = [];

    rl.question('Name? ', (answer) => answers.push(answer));
    source.emit('data', 'Ada\n');

    expect(out()).toBe('Name? ');
    expect(answers).toEqual(['Ada']);
  });

  it('setPrompt/prompt writes the prompt without prefixing the next line', () => {
    const source = input();
    const { stream, out } = capture();
    const rl = readline.createInterface({
      input: source,
      output: stream,
    }) as unknown as EventEmitter & {
      setPrompt(prompt: string): void;
      prompt(): void;
    };
    const lines: string[] = [];
    rl.on('line', (line) => lines.push(line as string));

    rl.setPrompt('rifty> ');
    rl.prompt();
    source.emit('data', 'hello\n');

    expect(out()).toBe('rifty> ');
    expect(lines).toEqual(['hello']);
  });

  it('cursorTo writes an ANSI absolute-column sequence', () => {
    const { stream, out } = capture();
    expect(readline.cursorTo(stream, 0)).toBe(true);
    expect(out()).toBe('\x1b[1G');
  });

  it('moveCursor writes relative ANSI movement sequences', () => {
    const { stream, out } = capture();
    expect(readline.moveCursor(stream, -2, 1)).toBe(true);
    expect(out()).toBe('\x1b[2D\x1b[1B');
  });

  it('clearLine writes an ANSI line-clear sequence', () => {
    const { stream, out } = capture();
    expect(readline.clearLine(stream, 0)).toBe(true);
    expect(out()).toBe('\x1b[2K');
  });

  it('clearScreenDown writes an ANSI clear-to-screen-end sequence', () => {
    const { stream, out } = capture();
    expect(readline.clearScreenDown(stream)).toBe(true);
    expect(out()).toBe('\x1b[0J');
  });

  it('emitKeypressEvents decodes key bytes into keypress events', () => {
    const source = input();
    const keys: string[] = [];
    readline.emitKeypressEvents(source);
    source.on('keypress', (_s, key) => keys.push((key as { name: string }).name));
    source.emit('data', 'a\x1b[A\r');
    expect(keys).toEqual(['a', 'up', 'return']);
  });
});
