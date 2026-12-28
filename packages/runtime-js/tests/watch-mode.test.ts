/** The watcher (`builtins/watch-mode/`) over Node's own modules: the program is a real Node process. */
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';
import * as util from 'node:util';
import { expect, it } from 'vitest';
import { runWatchMode } from '../src/builtins/watch-mode/watch-program.ts';

/** Node leaves the underscore in the child's line, and each child starts a watcher more. */
it.each([[['--watch_path=src']], [['--watch_path', 'src']], [['--watch-path', 'src', '--watch']]])(
  'a child of %j does not watch',
  (options) => {
    const lines: unknown[] = [];
    const child = new EventEmitter();
    runWatchMode({
      childProcess: {
        ...childProcess,
        spawn: ((...args: unknown[]) => lines.push(args[1]) && child) as never,
      },
      fs: { ...fs, watch: (() => new EventEmitter()) as never },
      path,
      url,
      util,
      killSignal: 'SIGTERM',
      process: {
        execArgv: [...options, '-r', './p.cjs', '--', 'a.js'],
        execPath: 'node',
        env: {},
        on: () => {},
      } as never,
      values: new Map([['--watch-path', ['src']]]),
      command: ['a.js', 'x'],
      colorize: false,
    });
    expect(lines).toEqual([['-r', './p.cjs', 'a.js', 'x']]);
  },
);

it('30 edits leave one process of the program and one watcher a file', async () => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'rifty-watch-mode-'));
  const main = path.join(directory, 'main.cjs');
  const dep = path.join(directory, 'dep.cjs');
  fs.writeFileSync(main, "require('./dep.cjs'); setInterval(() => {}, 1e3);");
  fs.writeFileSync(dep, '0');

  const watched = new Map<fs.FSWatcher, string>();
  const programs: childProcess.ChildProcess[] = [];
  // The watcher takes every listener off a child it ends.
  const alive = () => programs.filter((child) => (child.exitCode ?? child.signalCode) === null);
  /** The process that has told of `dep.cjs`: its files are watched. */
  let told = Promise.withResolvers<void>();
  const signals = new Map<string, () => void>();
  const ended = Promise.withResolvers<number>();
  const { NODE_OPTIONS: _options, ...env } = process.env;
  runWatchMode({
    childProcess: {
      ...childProcess,
      fork: ((...args: Parameters<typeof childProcess.fork>) => {
        const child = childProcess.fork(...args);
        programs.push(child);
        child.on('message', (message) => {
          if (JSON.stringify(message).includes('dep.cjs')) setImmediate(told.resolve);
        });
        return child;
      }) as typeof childProcess.fork,
    },
    fs: {
      ...fs,
      watch: ((file: string, options: object) => {
        const handle = fs.watch(file, options);
        watched.set(handle, file);
        const close = handle.close.bind(handle);
        handle.close = () => {
          watched.delete(handle);
          close();
        };
        return handle;
      }) as unknown as typeof fs.watch,
    },
    path,
    url,
    util,
    killSignal: 'SIGTERM',
    process: {
      execArgv: [],
      env,
      stdout: { write: () => true },
      on: (name: string, listener: () => void) => signals.set(name, listener),
      exit: ended.resolve,
    } as unknown as NodeJS.Process,
    values: new Map([['--watch', true]]),
    command: [main],
    colorize: false,
  });
  try {
    for (let edit = 1; edit <= 30; edit++) {
      await told.promise;
      expect([...watched.values()].sort()).toEqual([dep, main]);
      expect(alive().length).toBe(1);
      told = Promise.withResolvers();
      fs.writeFileSync(edit % 2 ? dep : main, `${fs.readFileSync(edit % 2 ? dep : main)} `);
    }
    await told.promise;
    signals.get('SIGTERM')?.();
    await ended.promise;
    expect([programs.length, alive().length, watched.size]).toEqual([31, 0, 0]);
  } finally {
    for (const child of alive()) child.kill('SIGKILL');
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
