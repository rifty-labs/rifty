/** A suspended command resumes after the shell gave the prompt back (ADR-0089). */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open };
}

const shell = () => new Shell({ fileSystem: new MemoryFsSync(), cwd: '/' });

it.each(['pgrep', 'timeout bad-duration echo unused'])(
  'an interrupted %s cannot overwrite the next command’s file',
  async (line) => {
    const sh = shell();
    const stop = new AbortController();
    const run = sh.run(`${line} 2>log`, { signal: stop.signal });
    stop.abort();
    expect((await run).exitCode).toBe(130);
    await sh.run('echo OK >log');
    // Cross the same module load. A live invocation still diagnoses the bad arguments.
    expect((await sh.run(line)).stderr).toContain(`${line.split(' ')[0]}:`);
    expect((await sh.run('cat log')).stdout).toBe('OK\n');
  },
);

it.each(['touch stale >log', 'touch stale <<<text', 'x=$(:) touch stale'])(
  '%s: does not start after a cancel during its setup',
  async (line) => {
    const sh = shell();
    const stop = new AbortController();
    const run = sh.run(line, { signal: stop.signal });
    stop.abort();
    expect((await run).exitCode).toBe(130);
    expect((await sh.run('test -e stale')).exitCode).toBe(1);
  },
);

// Only Shell's private job table. Wait through import even for the cancelled invocation.
it.each(['pkill -x sleep', 'env kill $!'])('cancels %s while it loads', async (line) => {
  const sh = shell();
  try {
    await sh.run('sleep infinity &');
    const stop = new AbortController();
    const run = sh.run(line, { signal: stop.signal, awaitAbortSettlement: true });
    stop.abort();
    expect((await run).exitCode).toBe(130);
    expect((await sh.run('pgrep -xc sleep')).stdout).toBe('1\n');
  } finally {
    await sh.dispose();
  }
});

it.each(['late', 'late >log 2>&1', 'late >>log 2>&1'])(
  '%s loses both writers on detach, even if it rejects later',
  async (line) => {
    const sh = shell();
    const stop = new AbortController();
    const started = gate();
    const resume = gate();
    const wrote = gate();
    const chunks: string[] = [];
    const bytes: string[] = [];
    sh.registerCommand('late', async (_, { stdout, stderr }) => {
      stdout.write('a');
      stderr.write('b');
      started.open();
      await resume.ready;
      stdout.write(Uint8Array.of(120));
      stderr.write('y');
      wrote.open();
      throw new Error('late rejection');
    });
    const run = sh.run(line, {
      signal: stop.signal,
      onChunk: (text, stream) => chunks.push(stream, text),
      onOutput: (data, stream) => bytes.push(stream, ...Array.from(data, String)),
    });
    await started.ready;
    stop.abort();
    const shown = line === 'late';
    expect(await run).toMatchObject({
      exitCode: 130,
      stdout: shown ? 'a' : '',
      stderr: shown ? 'b' : '',
    });
    if (!shown) expect((await sh.run('cat log')).stdout).toBe('ab');
    await sh.run('echo OK >log');
    resume.open();
    await wrote.ready;
    expect((await sh.run('cat log')).stdout).toBe('OK\n');
    expect(chunks).toEqual(shown ? ['stdout', 'a', 'stderr', 'b'] : []);
    expect(bytes).toEqual(shown ? ['stdout', '97', 'stderr', '98'] : []);
  },
);

// An inner shell opens its own redirects and waits for its own command (ADR-0230).
it.each([
  ['cancelled', "sh -c 'late >log 2>&1'", 130],
  ['cancelled', 'sh late.sh', 130],
  ['cancelled', "env timeout 9 sh -c 'late >log 2>&1'", 130],
  ['cut by timeout', "timeout 0.01 sh -c 'late >log 2>&1'", 124],
  ['cut by timeout', 'timeout 0.01 xargs late <late.sh >log 2>&1', 124],
])('%s: %s leaves the next command’s file alone', async (how, line, status) => {
  const sh = shell();
  const stop = new AbortController();
  const started = gate();
  const resume = gate();
  const ended = gate();
  sh.registerCommand('late', async (_, { stdout }) => {
    stdout.write('a');
    started.open();
    await resume.ready;
    stdout.write('stale');
    // The inner shell has its turn to report the rejection.
    setImmediate(ended.open);
    throw new Error('late rejection');
  });
  await sh.run("echo 'late >log 2>&1' >late.sh");
  const run = sh.run(line, {
    signal: stop.signal,
    awaitAbortSettlement: how === 'cut by timeout',
  });
  await started.ready;
  if (how === 'cancelled') stop.abort();
  expect((await run).exitCode).toBe(status);
  expect((await sh.run('cat log')).stdout).toBe('a');
  await sh.run('echo OK >log');
  resume.open();
  await ended.ready;
  expect((await sh.run('cat log')).stdout).toBe('OK\n');
});

it('keeps a supervised child’s final bytes and signal through physical exit', async () => {
  const sh = shell();
  const stop = new AbortController();
  const exit = gate();
  sh.registerCommand('child', async (_, { stderr }) => {
    await exit.ready;
    stderr.write('farewell');
    return { code: null, signal: 'SIGTERM' };
  });
  const run = sh.run('child', { signal: stop.signal, awaitAbortSettlement: true });
  stop.abort();
  exit.open();
  expect(await run).toMatchObject({
    exitCode: 130,
    stderr: 'farewell',
    exit: { code: null, signal: 'SIGTERM' },
  });
});

it('a job outlives the interrupted foreground on the same output', async () => {
  const sh = shell();
  const stop = new AbortController();
  const release = gate();
  const output: string[] = [];
  sh.registerCommand('job', async (_, { stdout }) => {
    await release.ready;
    stdout.write('job');
    return 0;
  });
  const run = sh.run('job & sleep infinity', {
    signal: stop.signal,
    onChunk: (text) => output.push(text),
  });
  stop.abort();
  expect((await run).exitCode).toBe(130);
  release.open();
  await sh.run('wait');
  expect(output).toEqual(['job']);
});

it.each(['touch stale >log >kept', '>log >kept'])(
  '%s: cancelled while its first file opens, does nothing more',
  async (line) => {
    const opening = gate();
    const release = gate();
    const fs = new MemoryFsSync();
    fs.writeFileSync('/kept', new TextEncoder().encode('kept'));
    const sh = new Shell({
      fileSystem: fs,
      mutationGuard: async (_, apply) => {
        opening.open();
        await release.ready;
        return apply();
      },
    });
    const stop = new AbortController();
    const run = sh.run(line, { signal: stop.signal });
    await opening.ready;
    stop.abort();
    release.open();
    expect((await run).exitCode).toBe(130);
    expect((await sh.run('cat kept')).stdout).toBe('kept');
    expect((await sh.run('test -e stale')).exitCode).toBe(1);
  },
);

it('drains accepted bytes through the host guard and leaves the same descriptor writable', async () => {
  const writing = gate();
  const release = gate();
  const fs = new MemoryFsSync();
  fs.writeFileSync('/log', new Uint8Array());
  const sh = new Shell({
    fileSystem: fs,
    mutationGuard: async (_, apply) => {
      writing.open();
      await release.ready;
      return apply();
    },
  });
  const stop = new AbortController();
  const later = gate();
  const wrote = gate();
  sh.registerCommand('write', async (_, { stdout, stderr }) => {
    stdout.write('a');
    stderr.write('b');
    await later.ready;
    stdout.write('stale');
    wrote.open();
    return 0;
  });
  await sh.run('exec >>log 2>&1');
  const run = sh.run('write', { signal: stop.signal });
  await writing.ready;
  stop.abort();
  release.open();
  expect((await run).exitCode).toBe(130);
  expect(new TextDecoder().decode(fs.readFileBytesSync('/log'))).toBe('ab');
  later.open();
  await wrote.ready;
  await sh.run('echo OK');
  expect(new TextDecoder().decode(fs.readFileBytesSync('/log'))).toBe('abOK\n');
});

it('reports a handler failure once and retires its saved writer', async () => {
  const sh = shell();
  const chunks: string[] = [];
  let write!: () => void;
  sh.registerCommand('fail', async (_, { stderr }) => {
    write = () => stderr.write('stale');
    throw new Error('failed');
  });
  const run = await sh.run('fail', { onChunk: (text) => chunks.push(text) });
  expect(run).toMatchObject({ exitCode: 1, stderr: 'fail: failed\n' });
  write();
  expect(chunks).toEqual(['fail: failed\n']);
});

it.each(['pgrep', 'timeout bad-duration echo unused'])(
  'waiting through the load of %s does not admit the cancelled command',
  async (line) => {
    const sh = shell();
    const stop = new AbortController();
    const run = sh.run(line, { signal: stop.signal, awaitAbortSettlement: true });
    stop.abort();
    expect(await run).toMatchObject({ exitCode: 130, stdout: '', stderr: '' });
  },
);

it('keeps background reports from a completed command when the next one is interrupted', async () => {
  const sh = shell();
  const stop = new AbortController();
  const started = gate();
  const chunks: string[] = [];
  let report!: () => void;
  sh.registerCommand('install', async (_, { stderr }) => {
    // As npm's durability warning, issued after the install returns.
    report = () => stderr.write('not saved');
    return 0;
  });
  sh.registerCommand('hold', () => {
    started.open();
    return new Promise<number>(() => {});
  });
  const run = sh.run('install && hold', {
    signal: stop.signal,
    onChunk: (text) => chunks.push(text),
  });
  await started.ready;
  stop.abort();
  expect((await run).exitCode).toBe(130);
  report();
  expect(chunks).toEqual(['not saved']);
});

it.each(['at once', 'later'])(
  'a supervised command cancelled %s still reports in the background once it returned',
  async (when) => {
    const sh = shell();
    const stop = new AbortController();
    const chunks: string[] = [];
    let report!: () => void;
    // npm past its last look at the signal: installed, not saved.
    sh.registerCommand('install', async (_, { stdout, stderr }) => {
      report = () => stderr.write('not saved');
      stdout.write('installed');
      if (when === 'later') {
        await Promise.resolve();
        stop.abort();
      }
      return 0;
    });
    await sh.run('install', {
      signal: stop.signal,
      awaitAbortSettlement: true,
      onChunk: (text) => {
        chunks.push(text);
        if (when === 'at once') stop.abort();
      },
    });
    report();
    expect(chunks).toEqual(['installed', 'not saved']);
  },
);

it('an abort inside onChunk also retires a handler that returns in the same turn', async () => {
  const sh = shell();
  const stop = new AbortController();
  const chunks: string[] = [];
  let write!: () => void;
  sh.registerCommand('ready', async (_, { stdout, stderr, signal }) => {
    stdout.write('ready');
    write = () => stderr.write('stale');
    return signal?.aborted ? 130 : 0;
  });
  const run = await sh.run('ready', {
    signal: stop.signal,
    onChunk: (text) => {
      chunks.push(text);
      stop.abort();
    },
  });
  expect(run.exitCode).toBe(130);
  write();
  expect(chunks).toEqual(['ready']);
});
