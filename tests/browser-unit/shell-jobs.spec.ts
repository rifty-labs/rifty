import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

// `kill`, `$!`, `wait` and `jobs` over the project's process table: unit rows are
// `packages/shell/tests/jobs.test.ts` (as bash and dash).
const FILES = {
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    scripts: { dev: 'node server.js', file: 'node -e 0' },
  }),
  'server.js': `require('http').createServer((q, r) => r.end('ok'))
    .listen(4100, () => console.log('up ' + process.pid));`,
  'catch.js': `process.on('SIGTERM', () => { console.log('caught'); setTimeout(() => process.exit(7), 50); });
    require('http').createServer((q, r) => r.end('ok')).listen(4100, () => console.log('up ' + process.pid));`,
  // Its commands run at the owner while it is blocked, its children's Workers are the owner's.
  'sync.js': `const { execSync, spawn } = require('child_process');
    const child = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.once('data', () => {
      console.log('kill=' + execSync('kill -0 ' + child.pid + '; echo $?; kill ' + child.pid + '; echo $?').toString().split('\\n').join(''));
      child.on('exit', (code, signal) => { console.log('child ' + code + ' ' + signal); setInterval(() => {}, 1000); console.log('idle'); });
    });`,
  // Killed by its own command, which it waits for.
  'self.js': `if (process.argv[2]) process.on('SIGTERM', () => { console.log('caught'); process.exit(3); });
    require('child_process').execSync('kill ' + process.pid + '; sleep 0.2');
    console.log('after');
    if (process.argv[2]) setTimeout(() => {}, 5000);`,
  // A child of a program, killed by its own command while a child of its own runs.
  'nested.js': `require('child_process').spawn(process.execPath, ['middle.js'], { stdio: 'inherit' })
      .on('exit', (code, signal) => console.log('middle ' + code + ' ' + signal));`,
  'middle.js': `const { execSync, spawn } = require('child_process');
    spawn(process.execPath, ['server.js']).stdout.once('data', () => {
      try { execSync('kill -HUP ' + process.pid + '; sleep 0.2'); } finally { console.log('survived'); }
    });`,
  'threads.js': `const { Worker } = require('worker_threads'); const { spawn } = require('child_process');
    new Worker('setInterval(() => {}, 1000)', { eval: true }).on('online', () =>
      spawn(process.execPath, ['server.js'], { stdio: 'inherit' }));`,
  // OPEN once the port answers, FREE once it does not.
  'port.js': `const want = process.argv[2];
    const ask = () => require('http').get('http://127.0.0.1:4100/', () => done('OPEN')).on('error', () => done('FREE'));
    const done = (is) => is === want ? (console.log(is), process.exit()) : setTimeout(ask, 50);
    ask();`,
};

const typed = async (page: Page, line: string): Promise<string> =>
  (await execLineKeys(page, line, [])).out.replaceAll('\r', '');
const run = async (page: Page, line: string): Promise<string> =>
  (await execLine(page, line)).out.replaceAll('\r', '');

const boot = async (page: Page, template: 'hidden-empty' | 'vite'): Promise<void> => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'shell-jobs', template, persistence: 'ephemeral' });
  if (template === 'hidden-empty')
    for (const [name, text] of Object.entries(FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
};
test.afterEach(async ({ page }) => closeOwner(page));

for (const target of ['%1', '$!'])
  test(`npm run dev &, work, kill ${target}: the tree ends and the port is free`, async ({
    page,
  }) => {
    await boot(page, 'hidden-empty');
    const started = await typed(page, 'npm run dev &');
    const pid = /^\[1\] (\d+)$/mu.exec(started)?.[1];
    expect(pid, started).toBeDefined();
    expect(await run(page, 'node port.js OPEN')).toContain('OPEN');
    expect(await run(page, 'echo $!')).toContain(pid);
    expect(await run(page, 'jobs')).toContain('[1]+  Running                    npm run dev &\n');
    // As Linux names Node 24's process.
    expect(await run(page, 'ps')).toMatch(/ npm run dev\n(?:.*\n)*.* MainThread\n/u);

    expect(await typed(page, `kill ${target}; echo "k=$?"`)).toContain('k=0\n');
    expect(await typed(page, 'while kill -0 $! 2>/dev/null; do sleep 0.02; done')).toContain(
      '[1]+  Terminated                 npm run dev\n',
    );
    expect(await run(page, 'node port.js FREE')).toContain('FREE');
    expect(await run(page, 'ps')).not.toMatch(/ (MainThread|npm.*|bash)\n/u);
    expect(await run(page, `kill ${pid} || echo gone`)).toContain(
      `bash: kill: (${pid}) - No such process\ngone\n`,
    );
  });

const LINE = 'PID=$!; node port.js OPEN; kill $PID; wait $PID; echo "w=$? $PID"; node port.js FREE';
for (const [name, line] of [
  ['one line', `node server.js & ${LINE}`],
  ['one sh -c line', `sh -c '${`node server.js & ${LINE}`.replaceAll("'", "'\\''")}'`],
  ['one line over npm', `npm run dev & ${LINE}`],
] as const)
  test(`${name} without a terminal's input: server, request, kill, wait`, async ({ page }) => {
    await boot(page, 'hidden-empty');
    const out = await run(page, line);
    const pid = /^w=143 (\d+)$/mu.exec(out)?.[1];
    expect(pid, out).toBeDefined();
    if (!name.includes('npm')) expect(out).toContain(`up ${pid}\n`);
    expect(out).toContain('OPEN\n');
    expect(out).toContain('FREE\n');
    expect(out).not.toMatch(/\[1\]|Running/u);
  });

test('a listener runs before the job ends, alone and behind npm; -9 ends it at once', async ({
  page,
}) => {
  await boot(page, 'hidden-empty');
  expect(
    await run(page, 'node catch.js & node port.js OPEN; kill $!; wait $!; echo "w=$?"'),
  ).toMatch(/caught\nw=7\n/u);
  await writeOwnerFile(
    page,
    '/scratch/package.json',
    FILES['package.json'].replace('server', 'catch'),
  );
  expect(await run(page, 'npm run dev & node port.js OPEN; kill %1; wait $!; echo "w=$?"')).toMatch(
    /caught\n(?:.*\n)*w=143\n/u,
  );
  const killed = await run(
    page,
    'node catch.js & node port.js OPEN; kill -9 $!; wait $!; echo "w=$?"',
  );
  expect(killed).toMatch(/bash: \d+ Killed {21}node catch\.js\nw=137\n/u);
  expect(killed).not.toContain('caught');
  const behindNpm = await run(
    page,
    'npm run dev & node port.js OPEN; kill -9 $!; wait $!; echo "w=$?"; node port.js FREE',
  );
  expect(behindNpm).toMatch(/OPEN\nbash: \d+ Killed {21}npm run dev\nw=137\nFREE\n$/u);
});

test('a function, `eval` or a file of several programs is one job, killed whole', async ({
  page,
}) => {
  await boot(page, 'hidden-empty');
  await writeOwnerFile(page, '/scratch/first.js', "console.log('first')");
  await writeOwnerFile(page, '/scratch/two.sh', 'node first.js\nnode server.js\n');
  await run(page, 'f() { node first.js; node server.js; }');
  for (const job of ['f', 'eval "$(cat two.sh)"', '. ./two.sh']) {
    const out = await run(
      page,
      `${job} & node port.js OPEN; ps; kill $!; wait $!; echo "w=$? $!"; node port.js FREE`,
    );
    const pid = /^w=143 (\d+)$/mu.exec(out)?.[1];
    expect(pid, out).toBeDefined();
    expect(out, job).toMatch(/^first\n/mu);
    // The job is alive beside the program it runs.
    expect(out, job).toMatch(new RegExp(`^ *${pid} `, 'mu'));
    expect(out, job).not.toContain(`up ${pid}\n`);
    expect(out, job).toContain('FREE\n');
  }
  await typed(page, 'f &');
  await run(page, 'node port.js OPEN');
  await typed(page, 'kill %1');
  expect(await typed(page, 'while kill -0 $! 2>/dev/null; do sleep 0.02; done')).toContain(
    '[1]+  Terminated                 f\n',
  );
  expect(await run(page, 'node port.js FREE')).toContain('FREE');
});

test('npm run dev & of the project whose server the Workbench starts: as any other script', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'shell-jobs-server',
    persistence: 'ephemeral',
    plan: {
      id: 'scratch',
      starterId: 'shell-jobs-server',
      templateId: 'shell-jobs-server',
      kind: 'node-server',
      port: 4100,
      entryPath: '/server.js',
      firstMaterialization: { kind: 'install' },
      files: {
        '/package.json': '{"name":"server","private":true}',
        '/port.js': FILES['port.js'],
        '/server.js': FILES['catch.js'].replace('process.exit(7)', 'process.exit(0)'),
      },
    },
  });
  const started = await typed(page, 'npm run dev &');
  const pid = /^\[1\] (\d+)$/mu.exec(started)?.[1];
  expect(pid, started).toBeDefined();
  expect(await run(page, 'node port.js OPEN; ps')).toMatch(
    new RegExp(`^ *${pid} .* npm run dev$`, 'mu'),
  );
  expect(await typed(page, 'kill %1')).not.toContain('No such');
  // Without a terminal's input no line tells of it: Enter does.
  await run(page, 'while kill -0 $! 2>/dev/null; do sleep 0.02; done');
  const told = await typed(page, '');
  expect(told).toContain('[1]+  Terminated                 npm run dev\n');
  expect(told).not.toContain('dev-server child');
  for (const [signal, status] of [
    ['TERM', 143],
    ['KILL', 137],
  ] as const) {
    const out = await run(
      page,
      `npm run dev & node port.js OPEN; kill -${signal} $!; wait $!; echo "w=$?"; node port.js FREE`,
    );
    expect(out).toContain(`w=${status}\nFREE\n`);
    expect(out).not.toContain('dev-server child');
  }
});

// npm 11.21.3 over dash 0.5.12: `w=143` too.
test('the script of `npm install &` is the job’s child and ends with it', async ({ page }) => {
  await boot(page, 'hidden-empty');
  const manifest = { name: 'app', version: '1.0.0', scripts: { prepare: 'node server.js' } };
  await writeOwnerFile(page, '/scratch/package.json', JSON.stringify(manifest));
  const pid = /^\[1\] (\d+)$/mu.exec(await typed(page, 'npm install &'))?.[1];
  expect(await run(page, 'node port.js OPEN')).toContain('OPEN');
  expect(await run(page, 'ps -A -o ppid,pid')).toMatch(new RegExp(`^\\s*${pid}\\s+\\d+$`, 'mu'));
  expect(await run(page, 'kill %1; wait %1; echo "w=$?"; node port.js FREE')).toContain(
    'w=143\nFREE\n',
  );
  expect(await run(page, 'ps')).not.toMatch(/ (MainThread|npm.*|bash)\n/u);
});

test('`npm run <script> &` whose program ends by itself ends with its status', async ({ page }) => {
  await boot(page, 'hidden-empty');
  expect(await run(page, 'npm run file > out.txt & wait $!; echo "w=$?"')).toBe('w=0\n');
});

test('a job killed before its program started never runs it', async ({ page }) => {
  await boot(page, 'hidden-empty');
  const out = await run(page, 'node server.js & kill $!; wait $!; echo "w=$?"; node port.js FREE');
  expect(out).toBe('w=143\nFREE\n');
});

test('a job outlives its line: the next line of the terminal sees it, its close ends it', async ({
  page,
}) => {
  await boot(page, 'hidden-empty');
  await run(page, 'node server.js & node port.js OPEN');
  expect(await run(page, 'kill -0 $!; echo "k=$?"')).toBe('k=0\n');
  const other = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const terminal = fixture.currentProject().terminals.open();
    let out = '';
    terminal.attach((chunk: string) => {
      out += chunk;
    });
    await terminal.run('jobs; sleep 100 & echo "own $!"').exited;
    await terminal.close();
    return out;
  }, sealedWorkbenchFixtureUrl);
  const own = /^own (\d+)$/mu.exec(other)?.[1];
  expect(other).toBe(`own ${own}\n`);
  expect(await run(page, `kill -0 ${own} || echo gone`)).toContain('gone\n');
});

test("another terminal's `pkill -f vite` ends a dev server the SDK runs, and its run says so", async ({
  page,
}) => {
  await boot(page, 'vite');
  const { exit, closed, again } = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const project = fixture.currentProject();
    const lines = project.terminals.open();
    const line = async (text: string): Promise<string> => {
      let out = '';
      const detach = lines.attach((chunk: string) => {
        out += chunk;
      });
      const run = lines.run(text);
      await run.exited;
      await run.close();
      detach();
      return out;
    };
    const server = project.run();
    await server.ready;
    const killed = await line('pgrep -af vite; pkill -f vite; echo "k=$?"');
    if (!/^\d+ node \S*\/vite --port 5174\r?\nk=0/u.test(killed)) throw new Error(killed);
    const exit = await server.exited;
    const closed = await server.close();
    // The port is free: the same server starts again on it.
    const next = project.run();
    const again = (await next.ready).port;
    await next.close();
    await lines.close();
    return { exit, closed, again };
  }, sealedWorkbenchFixtureUrl);
  expect(closed).toEqual(exit);
  // Vite's own SIGTERM listener closes the server and exits.
  expect(exit).toEqual({ code: 143, signal: null });
  expect(again).toBe(5174);
});

const FREED = 'node port.js OPEN; ';
for (const [line, answer] of [
  ['pkill -f "node server.js"', 'k=0\n'],
  ['kill $(pgrep -f server.js)', 'k=0\n'],
  ['pgrep -f server.js | xargs kill -9', 'k=0\n'],
  ['sh -c "pgrep -f server.js | xargs kill"', 'k=0\n'],
  ['pkill node', 'k=1\n'],
] as const)
  test(`npm run dev &, then ${line}`, async ({ page }) => {
    await boot(page, 'hidden-empty');
    const out = await run(page, `npm run dev & ${FREED}${line}; echo "k=$?"`);
    expect(out).toContain('OPEN\n');
    expect(out).toContain(answer);
    if (answer === 'k=0\n') expect(await run(page, 'node port.js FREE')).toContain('FREE\n');
    // The name is Node 24's own, `MainThread`: Linux finds no `node` either.
    else
      expect(await run(page, 'pgrep -x MainThread; pgrep -a npm; pkill Main')).toMatch(
        /^\d+\n\d+ npm run dev\n/u,
      );
  });

test('a file is in the table by the path it was typed as', async ({ page }) => {
  await boot(page, 'hidden-empty');
  await writeOwnerFile(page, '/scratch/dev.sh', 'node server.js\n');
  await writeOwnerFile(page, '/scratch/bin/tool', "#!/usr/bin/env node\nrequire('../server.js');");
  for (const [start, line] of [
    ['sh dev.sh', 'sh dev.sh'],
    ['bin/tool --port 1', 'node bin/tool --port 1'],
    ['env bin/tool --port 2', 'node bin/tool --port 2'],
  ])
    expect(
      await run(page, `${start} & ${FREED}pkill -f "^${line}$"; echo "k=$?"; kill -9 $!; wait`),
      start,
    ).toContain('OPEN\nk=0\n');
});

test("a program's children by name: pgrep and pkill see across processes", async ({ page }) => {
  await boot(page, 'hidden-empty');
  await writeOwnerFile(
    page,
    '/scratch/parent.js',
    `const { exec, spawn } = require('child_process');
    const child = spawn('node', ['server.js', '--tag']);
    child.stdout.once('data', () => exec('pgrep -af "[-]-tag"; pkill -f "[-]-tag"; echo "k=$?"', (e, out) =>
      console.log(out.replace(/^\\d+ /, child.pid === parseInt(out) ? 'child ' : 'other '))));
    child.on('exit', (code, signal) => console.log('exit ' + code + ' ' + signal));`,
  );
  const out = await run(page, 'node parent.js');
  expect(out).toContain('child node server.js --tag\nk=0\n');
  expect(out).toContain('exit null SIGTERM\n');
});

test('a job whose program has a thread and a child: its own commands signal, the job ends whole', async ({
  page,
}) => {
  await boot(page, 'hidden-empty');
  const idle = page.workers().length;
  // The program blocks on `kill`, which the owner runs for it.
  await typed(page, 'node sync.js > sync.log &');
  expect(
    await run(page, 'while ! grep -q idle sync.log; do sleep 0.05; done; cat sync.log'),
  ).toContain('kill=00\nchild null SIGTERM\nidle\n');
  expect(await run(page, 'kill $!; wait $!; echo "w=$?"')).toContain('w=143\n');

  // As Node 24: no listener, no return; else it runs once the call has returned. With nothing left
  // to do Node ends before it (backlog: node-eval-unref-timer-fires-during-drain).
  expect(await run(page, 'node self.js; echo "w=$?"')).toMatch(/w=143\n$/u);
  expect(await run(page, 'node self.js on; echo "w=$?"')).toMatch(/after\ncaught\nw=3\n$/u);

  expect(await run(page, 'node nested.js; node port.js FREE')).toMatch(
    /^middle null SIGHUP\nFREE\n$/u,
  );

  for (const [start, signal, status] of [
    ['node threads.js', '', 143],
    ['node threads.js', '-9', 137],
    ['npm run dev', '-9', 137],
  ] as const) {
    if (start.startsWith('npm'))
      await writeOwnerFile(
        page,
        '/scratch/package.json',
        FILES['package.json'].replace('server', 'threads'),
      );
    const out = await run(
      page,
      `${start} & node port.js OPEN; kill ${signal} $!; wait $!; echo "w=$?"; node port.js FREE`,
    );
    expect(out, start).toMatch(new RegExp(`w=${status}\\n(?:.*\\n)*FREE\\n`, 'u'));
  }
  expect(await run(page, 'ps')).not.toMatch(/ (MainThread|npm.*|bash)\n/u);
  await expect.poll(() => page.workers().length, { timeout: 10_000 }).toBeLessThanOrEqual(idle);
});
