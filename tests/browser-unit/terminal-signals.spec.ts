/**
 * Ctrl-C and Ctrl-\ in the Workbench terminal reach the programs, which decide (ADR-0651).
 * Readings: Node 24.16.0 and the same lines typed into interactive bash 5.3 on a PTY, 2026-12-23.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  BY_PID,
  CASES,
  SH_FILE_TIMEOUT,
  files as execFiles,
  limited,
  onNode as onExecNode,
} from '../fixtures/exec-signals.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { routeRegistry } from './fixtures/npm-fallback/install.ts';
import { answer } from './fixtures/npm-fallback/scripts.ts';

const CTRL_C = '\x03';
const CTRL_BACKSLASH = '\x1c';
const INTERRUPTED = { code: null, signal: 'SIGINT' };

async function boot(page: Page, workspaceId: string, npmImageMode?: 'fallback'): Promise<void> {
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId,
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
    ...(npmImageMode ? { npmImageMode } : {}),
  });
  await writeOwnerFile(
    page,
    '/scratch/.npmrc',
    'update-notifier=false\naudit=false\nprogress=false\n',
  );
}

/** A colour, and a frame of npm's spinner with its own erasure. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are terminal controls
const UNSEEN = /\x1b\[[0-9;]*m|[⠀-⣿]\x1b\[1G\x1b\[0K/g;

/** Lines as the screen shows them; two processes of one group print in either order. */
const lines = (text: string) =>
  text
    .replace(UNSEEN, '')
    .replace(/\^[C\\]/, '$&\n')
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => line !== '')
    .sort();

test('real programs shut down their own way on Ctrl-C', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page, 'terminal-signals-real');
  const programs = new URL('./fixtures/terminal-signals/', import.meta.url);
  const manifest = JSON.parse(
    readFileSync(
      new URL('../registry-locks/bu-terminal-signals/package.json', import.meta.url),
      'utf8',
    ),
  );
  const files = {
    ...registryLockFile('package-lock.json', 'bu-terminal-signals'),
    'package.json': JSON.stringify({ ...manifest, scripts: { dev: 'node parent.cjs' } }),
    ...Object.fromEntries(
      readdirSync(programs).map((name) => [name, readFileSync(new URL(name, programs), 'utf8')]),
    ),
  };
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const install = await execLine(page, 'npm install --ignore-scripts');
    expect(install.exit, install.out).toBe(0);

    const rows: readonly {
      readonly line: string;
      readonly up: string;
      /** Two programs say it. */
      readonly both?: true;
      readonly node: string;
      readonly exit: { readonly code: number | null; readonly signal: string | null };
    }[] = [
      {
        line: 'node express.cjs && echo NEXT',
        up: 'RD',
        node: 'RD\n^Cclosing\ngoodbye\nNEXT\n',
        exit: { code: 0, signal: null },
      },
      // The port is free: the same server starts again.
      {
        line: 'node express.cjs && echo NEXT',
        up: 'RD',
        node: 'RD\n^Cclosing\ngoodbye\nNEXT\n',
        exit: { code: 0, signal: null },
      },
      // Nest runs its hooks, then sends itself the signal: the line ends with it.
      {
        line: 'node nest.cjs; echo NEXT',
        up: 'RD',
        node: 'RD\n^Cdb closed\nshutdown SIGINT\n',
        exit: INTERRUPTED,
      },
      {
        line: 'node_modules/.bin/concurrently -n a,b "node worker.cjs a" "node worker.cjs b" && echo NEXT',
        up: ' up',
        both: true,
        node: '[a] a up\n[b] b up\n^C[b] b stopped\n[a] a stopped\n[a] node worker.cjs a exited with code SIGINT\n[b] node worker.cjs b exited with code SIGINT\nNEXT\n',
        exit: { code: 0, signal: null },
      },
      // It hears the key before it sees its program end of it: that is no crash to restart from.
      {
        line: 'node_modules/.bin/concurrently --restart-tries 2 "node keeper.cjs worker"; echo NEXT',
        up: 'worker RD',
        node: '[0] worker RD\n^C[0] node keeper.cjs worker exited with code SIGINT\nNEXT\n',
        exit: { code: 0, signal: null },
      },
      {
        line: 'node parent.cjs; echo NEXT',
        up: 'child up',
        node: 'child up\n^Cchild stopped\nparent waits\nchild ended 0 null\nNEXT\n',
        exit: { code: 0, signal: null },
      },
      {
        line: 'npm run dev; echo NEXT',
        up: 'child up',
        node: '\n> dev\n> node parent.cjs\n\nchild up\n^Cchild stopped\nparent waits\nchild ended 0 null\n',
        exit: INTERRUPTED,
      },
    ];
    for (const { line, up, both, node, exit } of rows) {
      const run = await execLineKeys(page, line, [
        ...(both ? [{ after: up, key: '' }] : []),
        { after: up, key: CTRL_C },
      ]);
      expect.soft(lines(run.out), line).toEqual(lines(node));
      expect.soft(run.exit, line).toEqual(exit);
    }
    expect(await readOwnerFile(page, '/scratch/flushed.txt')).toMatchObject({ text: 'saved' });
  } finally {
    await closeOwner(page);
  }
});

/**
 * `levels.cjs <how a child starts> <listener of each level>`: `x` exits 3 a moment after the
 * signal, `n` ends when its child has, `q` listens for SIGQUIT, `-` has none.
 */
test('every level of a tree of programs gets the key and sees its child end as Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await boot(page, 'terminal-signals-levels');
  const rows: readonly (readonly [line: string, key: string, node: string[], status: number])[] = [
    [
      'node levels.cjs direct -,x,-',
      CTRL_C,
      ['L3 RD', 'L2 exit 3', 'L2 got SIGINT', 'L2 sees null SIGINT'],
      130,
    ],
    [
      'node levels.cjs direct x,-,-',
      CTRL_C,
      ['L3 RD', 'L1 exit 3', 'L1 got SIGINT', 'L1 sees null SIGINT'],
      3,
    ],
    [
      'node levels.cjs shell x,-',
      CTRL_C,
      ['L2 RD', 'L1 exit 3', 'L1 got SIGINT', 'L1 sees null SIGINT'],
      3,
    ],
    [
      'node levels.cjs shell n,n,n',
      CTRL_C,
      [
        'L3 RD',
        'L1 exit 0',
        'L1 got SIGINT',
        'L1 sees null SIGINT',
        'L2 exit 0',
        'L2 got SIGINT',
        'L2 sees null SIGINT',
        'L3 exit 0',
        'L3 got SIGINT',
      ],
      0,
    ],
    ['node levels.cjs sync -,x', CTRL_C, ['L2 RD', 'L2 exit 3', 'L2 got SIGINT'], 130],
    ['node levels.cjs npm -,-', CTRL_C, ['L2 RD'], 130],
    [
      'node levels.cjs npm n,n',
      CTRL_C,
      ['L2 RD', 'L1 exit 0', 'L1 got SIGINT', 'L1 sees null SIGINT', 'L2 exit 0', 'L2 got SIGINT'],
      0,
    ],
    [
      'npm run -s m -- direct n,n,n',
      CTRL_C,
      [
        'L3 RD',
        'L1 exit 0',
        'L1 got SIGINT',
        'L1 sees 0 null',
        'L2 exit 0',
        'L2 got SIGINT',
        'L2 sees 0 null',
        'L3 exit 0',
        'L3 got SIGINT',
      ],
      130,
    ],
    [
      'node levels.cjs direct q,-',
      CTRL_BACKSLASH,
      ['L2 RD', 'L1 exit 4', 'L1 got SIGQUIT', 'L1 sees null SIGQUIT'],
      4,
    ],
  ];
  try {
    await writeOwnerFile(
      page,
      '/scratch/levels.cjs',
      readFileSync(new URL('./fixtures/terminal-signals/levels.cjs', import.meta.url), 'utf8'),
    );
    await writeOwnerFile(
      page,
      '/scratch/package.json',
      JSON.stringify({ name: 'm', scripts: { m: 'node levels.cjs' } }),
    );
    for (const [line, key, node, status] of rows) {
      const run = await execLineKeys(page, line, [{ after: ' RD', key }]);
      const caret = key === CTRL_C ? '^C' : '^\\';
      expect.soft(lines(run.out), line).toEqual([...node, caret].sort());
      expect
        .soft(run.exit, line)
        .toEqual(status === 130 ? INTERRUPTED : { code: status, signal: null });
    }
  } finally {
    await closeOwner(page);
  }
});

/** `sleeping.cjs <parent> <child> <call>`: `L` listens for SIGINT, `n` does not. */
test('a program asleep in a synchronous call takes the key as Node: dead at once, or once the call returns', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await boot(page, 'terminal-signals-sleeping');
  const caught = ['child RD', 'child hears', 'child done'];
  const woken = ['parent hears', 'parent goes on', 'parent exit 0'];
  const died = 'null SIGINT';
  // execSync's own `sh` dies of the key; its pipe is the child's until that ends.
  const rows: readonly (readonly [args: string, node: string[], exit: object])[] = [
    ...['execSync', 'execFileSync', 'spawnSync'].flatMap((call) => {
      const how = call === 'spawnSync' ? 'returned' : 'threw';
      const ends = { code: 0, signal: null };
      return [
        [`n n ${call}`, ['child RD'], INTERRUPTED],
        [`n L ${call}`, caught, INTERRUPTED],
        [`L n ${call}`, ['child RD', `${how} ${died}`, ...woken], ends],
        [
          `L L ${call}`,
          [...caught, `${how} ${call === 'execSync' ? died : '5 null'}`, ...woken],
          ends,
        ],
      ] as const;
    }),
  ];
  try {
    const program = new URL('./fixtures/terminal-signals/sleeping.cjs', import.meta.url);
    await writeOwnerFile(page, '/scratch/sleeping.cjs', readFileSync(program, 'utf8'));
    const idle = page.workers().length;
    for (const [args, node, exit] of rows) {
      const line = `node sleeping.cjs ${args}`;
      const run = await execLineKeys(page, line, [{ after: 'child RD', key: CTRL_C }]);
      expect.soft(lines(run.out), line).toEqual(lines(`^C\n${node.join('\n')}`));
      expect.soft(run.exit, line).toEqual(exit);
      await expect.poll(() => page.workers().length, { timeout: 10_000 }).toBe(idle);
    }
  } finally {
    await closeOwner(page);
  }
});

/** A `sh` is dash: it has no listener and dies of the key, whatever its program makes of it. */
test('a program that died of the key starts nothing more: not the rest of its line, not a child', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await boot(page, 'terminal-signals-dead');
  const programs = new URL('./fixtures/terminal-signals/', import.meta.url);
  const caught = ['L1 RD', 'L1 exit 0', 'L1 got SIGINT'];
  const ended = { code: 0, signal: null };
  const rows: readonly (readonly [
    line: string,
    key: string,
    node: readonly string[],
    exit: { readonly code: number | null; readonly signal: string | null },
  ])[] = [
    ['npm run -s and', CTRL_C, caught, INTERRUPTED],
    ['npm run -s semi', CTRL_C, caught, INTERRUPTED],
    ['npm run -s or', CTRL_C, ['L1 RD'], INTERRUPTED],
    ['npm run -s semi0', CTRL_C, ['L1 RD'], INTERRUPTED],
    ['npm run -s nest', CTRL_C, caught, INTERRUPTED],
    ['npm run -s one && npm run -s and', CTRL_C, caught, INTERRUPTED],
    ["sh -c 'node levels.cjs direct n && echo NEXT'", CTRL_C, caught, INTERRUPTED],
    ["sh -c 'node levels.cjs direct - || echo NEXT'", CTRL_C, ['L1 RD'], INTERRUPTED],
    ["sh -c 'node levels.cjs direct n' && echo OUT", CTRL_C, caught, INTERRUPTED],
    [
      `sh -c 'sh -c "node levels.cjs direct n; echo IN"; echo MID'; echo OUT`,
      CTRL_C,
      caught,
      INTERRUPTED,
    ],
    // bash also prints `Quit (core dumped) sh …`.
    [
      "sh -c 'node levels.cjs direct -; echo NEXT'; echo st=$?",
      CTRL_BACKSLASH,
      ['L1 RD', 'st=131'],
      ended,
    ],
    // A sh file is a process with no listener; what it `exec`s is that process.
    ['./two.sh; echo OUT', CTRL_C, caught, INTERRUPTED],
    ['sh two.sh && echo OUT', CTRL_C, caught, INTERRUPTED],
    ['./nest.sh', CTRL_C, caught, INTERRUPTED],
    ['./become.sh && echo OUT', CTRL_C, [...caught, 'OUT'], ended],
    [`sh -c 'exec node levels.cjs direct n' && echo OUT`, CTRL_C, [...caught, 'OUT'], ended],
    ['./npm.sh; echo OUT', CTRL_C, caught, INTERRUPTED],
    // No program of its own: the terminal's shell goes on after a clean exit.
    ['(node levels.cjs direct n; echo NEXT)', CTRL_C, [...caught, 'NEXT'], ended],
    ['node steps.cjs', CTRL_C, [...caught, 'step one'], INTERRUPTED],
    [
      'node supervisor.cjs',
      CTRL_C,
      ['> worker RD', 'worker RD', 'worker stops', 'worker stopped'],
      INTERRUPTED,
    ],
    ...['direct', 'shell', 'builtin'].map(
      (how) =>
        [
          `node keeper.cjs ${how}; echo NEXT`,
          CTRL_C,
          ['worker RD', 'keeper stops', 'worker stopped null SIGINT', 'NEXT'],
          ended,
        ] as const,
    ),
    // xargs has no listener: it starts no second program.
    [
      "printf 'n\\nn\\n' | xargs -n1 node levels.cjs direct; echo NEXT",
      CTRL_C,
      caught,
      INTERRUPTED,
    ],
    [
      'node orphan.cjs',
      CTRL_C,
      ['child RD', 'child disconnected', 'child exit', 'child ignores', 'child input ends'],
      INTERRUPTED,
    ],
    ['node orphan.cjs unref', CTRL_C, ['child RD', 'child runs leaf', 'child stops'], INTERRUPTED],
    ['node starting.cjs', CTRL_C, ['parent RD up', 'parent hears', 'sh ended null SIGINT'], ended],
    ['node farewell.cjs', CTRL_C, ['child RD', 'gone'], INTERRUPTED],
    ['node replaced.cjs', CTRL_C, ['child RD', 'parent hears', 'sh ended 4 null'], ended],
  ];
  try {
    for (const name of [
      ...['levels.cjs', 'steps.cjs', 'supervisor.cjs', 'keeper.cjs', 'orphan.cjs', 'starting.cjs'],
      ...['farewell.cjs', 'replaced.cjs'],
    ])
      await writeOwnerFile(page, `/scratch/${name}`, readFileSync(new URL(name, programs), 'utf8'));
    for (const [name, text] of Object.entries({
      'two.sh': 'node levels.cjs direct n && echo NEXT\necho END',
      'nest.sh': './two.sh\necho OUTER',
      'become.sh': 'exec node levels.cjs direct n',
      'npm.sh': 'exec npm run -s one',
    }))
      await writeOwnerFile(page, `/scratch/${name}`, `#!/bin/sh\n${text}\n`);
    await writeOwnerFile(
      page,
      '/scratch/package.json',
      JSON.stringify({
        name: 'm',
        scripts: {
          one: 'node levels.cjs direct n',
          and: 'node levels.cjs direct n && echo NEXT',
          semi: 'node levels.cjs direct n; echo NEXT',
          or: 'node levels.cjs direct - || echo NEXT',
          semi0: 'node levels.cjs direct -; echo NEXT',
          nest: "sh -c 'node levels.cjs direct n && echo IN' && echo OUT",
        },
      }),
    );
    for (const [line, key, node, exit] of rows) {
      const run = await execLineKeys(
        page,
        line,
        line === 'node supervisor.cjs'
          ? [
              { after: ' RD', key: '' },
              { after: ' RD', key },
            ]
          : [{ after: ' RD', key }],
      );
      const caret = key === CTRL_C ? '^C' : '^\\';
      expect.soft(lines(run.out), line).toEqual([...node, caret].sort());
      expect.soft(run.exit, line).toEqual(exit);
    }
  } finally {
    await closeOwner(page);
  }
});

/** Each of these wakes a living program; the dead one's ways out are in `wakes.cjs`. */
const WAKES = [
  ...['child message', 'child exit', 'timeout', 'immediate', 'watch', 'watchFile', 'http server'],
  ...['http client', 'stdin', 'message port', 'broadcast', 'timers promise', 'compile'],
  ...['instantiate', 'compression', 'fetch'],
];
test('nothing a dead parent is woken by gets out of it or harms its children', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page, 'terminal-signals-wakes');
  const requests: string[] = [];
  await page.context().route('https://leak.test/**', (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  // The WebSockets of a run.
  const sockets: { closed?: number }[] = [];
  const outside = createServer().on('upgrade', ({ headers }, socket) => {
    const opened: (typeof sockets)[number] = {};
    sockets.push(opened);
    const accept = createHash('sha1')
      .update(`${headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    // The first bytes are the close frame.
    socket.once('data', () => {
      opened.closed ??= Date.now();
      socket.end();
    });
    socket
      .on('error', () => {})
      .on('close', () => {
        opened.closed ??= Date.now();
      });
  });
  await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve));
  const { port } = outside.address() as AddressInfo;
  const program = new URL('./fixtures/terminal-signals/wakes.cjs', import.meta.url);
  const children = ['child runs leaf', 'child stopped', 'child stops', 'leaf'];
  const dies = { after: 'parent RD', key: CTRL_C };
  const steps = [dies, { after: 'child stops', key: 'typed\r' }];
  try {
    await writeOwnerFile(page, '/scratch/wakes.cjs', readFileSync(program, 'utf8'));
    const url = outsideOrigin(`ws://127.0.0.1:${port}`);
    await writeOwnerFile(page, '/scratch/outside.txt', url);
    const alive = await execLineKeys(page, 'node wakes.cjs alive', steps);
    expect
      .soft(lines(alive.out).filter((line) => line.startsWith('parent woke')))
      .toEqual(WAKES.map((name) => `parent woke: ${name}`).sort());
    // The second start listens on the ports of the first.
    for (const [run, over, status] of [
      ['node wakes.cjs', [], INTERRUPTED],
      [
        'node wakes.cjs over',
        ['over reads typed', 'over sees null SIGINT'],
        { code: 0, signal: null },
      ],
    ] as const) {
      // A second Ctrl-C while the child, which catches it, runs nothing that would die of it. Its
      // echo: the terminal is not raw.
      const again = over.length === 0 ? [{ after: 'child stops', key: CTRL_C }] : [];
      const keys = again.length === 0 ? steps : [dies, ...again, { after: '^C', key: 'typed\r' }];
      sockets.length = 0;
      const { out, exit } = await execLineKeys(page, run, keys);
      // The one it opened alive, closed as it died: its child went on for a second and a half.
      expect.soft(sockets, run).toHaveLength(1);
      expect.soft(sockets[0]?.closed, run).toBeLessThan(Date.now() - 1_000);
      expect
        .soft(
          lines(out.replaceAll('^C', '^C\n')).filter((line) => line !== 'typed'),
          run,
        )
        .toEqual([...children, ...over, 'parent RD', '^C', ...again.map(() => '^C')].sort());
      expect.soft(exit, run).toEqual(status);
      expect.soft(await readOwnerFile(page, '/scratch/leak.txt'), run).toMatchObject({ ok: false });
      for (const [name, text] of [
        ['logged.txt', 'logged stops\nlogged stopped\n'],
        ['child.txt', 'spawned leaf\n'],
        ['held.txt', ''],
      ])
        expect.soft(await readOwnerFile(page, `/scratch/${name}`), run).toMatchObject({ text });
    }
    expect(requests).toEqual([]);
  } finally {
    outside.close();
    await closeOwner(page);
  }
});

/** What `held.cjs` leaves; every line but the two last keeps the terminal, dead parent or not. */
test("what a parent held when it died is its children's: a file, a lock, the input, the terminal", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await boot(page, 'terminal-signals-held');
  const key = { after: 'child RD', key: CTRL_C };
  const over = ['child RD', 'over sees null SIGINT'];
  const stops = ['child stops', 'child stopped'];
  const rows: readonly {
    readonly line: string;
    readonly keys: readonly { readonly after: string; readonly key: string }[];
    readonly node: readonly string[];
    readonly exit?: typeof INTERRUPTED;
    readonly files?: Readonly<Record<string, string>>;
  }[] = [
    // It computes at the key: death must not wait until it looks.
    {
      line: 'over busy',
      keys: [{ after: 'parent RD', key: CTRL_C }],
      node: [...over, ...stops, 'parent RD', '^C'],
    },
    // The line's own program, asleep: the key is its child's too.
    {
      line: 'polls; echo NEXT',
      keys: [{ after: 'parent RD', key: CTRL_C }],
      node: ['child RD', ...stops, 'parent RD', '^C'],
      exit: INTERRUPTED,
    },
    {
      line: 'over log',
      keys: [key],
      node: [...over, '^C'],
      files: { 'log.txt': 'child stops\nchild stopped\n' },
    },
    { line: 'over database', keys: [key], node: [...over, ...stops, 'child saved', '^C'] },
    ...['read', 'flows'].map((how) => ({
      line: `over ${how}`,
      keys: [key, { after: 'child stops', key: 'typed\r' }],
      node: [...over, ...stops, 'typed', 'child reads typed', '^C'],
    })),
    {
      line: 'over terminal',
      keys: [key, { after: 'child waits', key: CTRL_C }],
      node: [...over, ...stops, 'child waits', 'child hears again', '^C', '^C'],
    },
    { line: 'over thread', keys: [key], node: [...over, ...stops, '^C'] },
    // The first signal is what it died of, whatever comes next.
    {
      line: 'over ignored',
      keys: [key, { after: '^C', key: CTRL_BACKSLASH }],
      node: [...over, '^C', '^\\'],
    },
    {
      line: 'ignored; echo NEXT',
      keys: [key, { after: '^C', key: CTRL_BACKSLASH }],
      node: ['child RD', '^C', '^\\'],
      exit: INTERRUPTED,
    },
    // Its shell is dead of the key when the supervisor's own SIGTERM comes: that reaches nobody.
    { line: 'kills', keys: [key], node: ['child RD', ...stops, 'parent sees its shell end', '^C'] },
  ];
  try {
    await writeOwnerFile(
      page,
      '/scratch/held.cjs',
      readFileSync(new URL('./fixtures/terminal-signals/held.cjs', import.meta.url), 'utf8'),
    );
    for (const { line, keys, node, exit, files } of rows) {
      const run = await execLineKeys(page, `node held.cjs ${line}`, keys);
      expect.soft(lines(run.out.replaceAll(/\^[C\\]/g, '$&\n')), line).toEqual([...node].sort());
      expect.soft(run.exit, line).toEqual(exit ?? { code: 0, signal: null });
      expect
        .soft(await readOwnerFile(page, '/scratch/late.txt'), line)
        .toMatchObject({ ok: false });
      for (const [name, text] of Object.entries(files ?? {}))
        expect.soft(await readOwnerFile(page, `/scratch/${name}`), line).toMatchObject({ text });
    }
  } finally {
    await closeOwner(page);
  }
});

test('a program without a listener dies, one with a listener gets every Ctrl-C, Ctrl-\\ ends a stuck one', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await boot(page, 'terminal-signals-keys');
  const hold = 'setInterval(()=>{},1e3)';
  const program = (body: string) => `node -e "${body}"`;
  const rows: readonly (readonly [
    line: string,
    steps: readonly { readonly after: string; readonly key: string }[],
    out: string,
    exit: { readonly code: number | null; readonly signal: string | null },
  ])[] = [
    [
      `${program(`console.log('RD');${hold}`)}; echo NEXT`,
      [{ after: 'RD', key: CTRL_C }],
      'RD\n^C',
      INTERRUPTED,
    ],
    [
      `${program(`process.on('SIGINT',(s,n)=>{console.log('H '+s+' '+n);process.exit(7)});console.log('RD');${hold}`)} || echo st=$?`,
      [{ after: 'RD', key: CTRL_C }],
      'RD\n^CH SIGINT 2\nst=7\n',
      { code: 0, signal: null },
    ],
    [
      `${program(`let n=0;process.on('SIGINT',()=>{console.log('H'+ ++n);if(n==3)process.exit(0)});console.log('RD');${hold}`)} && echo NEXT`,
      [
        { after: 'RD', key: CTRL_C },
        { after: 'H1', key: CTRL_C },
        { after: 'H2', key: CTRL_C },
      ],
      'RD\n^CH1\n^CH2\n^CH3\nNEXT\n',
      { code: 0, signal: null },
    ],
    [
      program(`process.once('SIGINT',()=>console.log('H1'));console.log('RD');${hold}`),
      [
        { after: 'RD', key: CTRL_C },
        { after: 'H1', key: CTRL_C },
      ],
      'RD\n^CH1\n^C',
      INTERRUPTED,
    ],
    [program("console.log('RD');for(;;);"), [{ after: 'RD', key: CTRL_C }], 'RD\n^C', INTERRUPTED],
    // bash also prints `Quit (core dumped) node …`; rifty's terminal prints no such notice.
    [
      `${program("process.on('SIGINT',()=>{});console.log('RD');for(;;);")}; echo st=$?`,
      [
        { after: 'RD', key: CTRL_C },
        { after: '^C', key: CTRL_BACKSLASH },
      ],
      'RD\n^C^\\st=131\n',
      { code: 0, signal: null },
    ],
    [
      `${program(`process.on('SIGINT',()=>console.log('no'));console.log('RD');${hold}`)}; echo st=$?`,
      [
        { after: 'RD', key: CTRL_C },
        { after: 'no', key: CTRL_BACKSLASH },
      ],
      'RD\n^Cno\n^\\st=131\n',
      { code: 0, signal: null },
    ],
  ];
  try {
    for (const [line, steps, out, exit] of rows) {
      const run = await execLineKeys(page, line, steps);
      expect.soft(run.out.replaceAll('\r', ''), line).toBe(out);
      expect.soft(run.exit, line).toEqual(exit);
    }
  } finally {
    await closeOwner(page);
  }
});

test('Ctrl-C spares a background job; a stop and a closed tab give a program two seconds', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await boot(page, 'terminal-signals-ends');
  const saves = (signal: string, file: string) =>
    `const fs=require('node:fs');process.on('${signal}',()=>setTimeout(()=>{fs.writeFileSync('${file}','${signal}');process.exit(0)},200));setInterval(()=>{},1000);console.log('RD');`;
  try {
    await writeOwnerFile(
      page,
      '/scratch/job.cjs',
      "process.on('SIGINT',()=>console.log('JOB HIT'));setInterval(()=>{},1000);console.log('JOB UP');",
    );
    await writeOwnerFile(page, '/scratch/term.cjs', saves('SIGTERM', 'term.txt'));
    await writeOwnerFile(page, '/scratch/hup.cjs', saves('SIGHUP', 'hup.txt'));
    await writeOwnerFile(
      page,
      '/scratch/deaf.cjs',
      "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('RD');",
    );
    const front = await execLineKeys(
      page,
      `node job.cjs & node -e "setTimeout(()=>console.log('RD'),1500);setInterval(()=>{},1e3)"`,
      [{ after: 'RD', key: CTRL_C }],
    );
    expect(front.exit).toEqual(INTERRUPTED);
    expect(front.out).toContain('JOB UP');
    const jobs = await execLine(page, 'sleep 0.3; jobs');
    expect(jobs.out).toContain('node job.cjs');
    expect(front.out + jobs.out).not.toContain('JOB HIT');

    const ends = await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const start = async (line: string) => {
        const terminal = fixture.currentProject().terminals.open();
        const up = new Promise<void>((resolve) =>
          terminal.attach((chunk: string) => chunk.includes('RD') && resolve()),
        );
        const run = terminal.run(line, { stdinIsTTY: true });
        await up;
        return { terminal, run };
      };
      const [term, hup, deaf] = await Promise.all(
        ['node term.cjs', 'node hup.cjs', 'node deaf.cjs'].map(start),
      );
      const [termExit, , deafExit] = await Promise.all([
        term!.run.stop(),
        hup!.terminal.close(),
        deaf!.run.stop(),
      ]);
      return { termExit, deafExit };
    }, sealedWorkbenchFixtureUrl);
    expect(ends.termExit).toEqual({ code: 0, signal: null });
    // It ignores SIGTERM: the hard end came.
    expect(ends.deafExit).toEqual({ code: null, signal: 'SIGKILL' });
    expect(await readOwnerFile(page, '/scratch/term.txt')).toMatchObject({ text: 'SIGTERM' });
    expect(await readOwnerFile(page, '/scratch/hup.txt')).toMatchObject({ text: 'SIGHUP' });
  } finally {
    await closeOwner(page);
  }
});

// npm 11.21.3 (dash 0.5.12) outlives the key that ends a package's script, and undoes the install.
for (const npm of ['rifty’s', 'the original'] as const)
  test(`a key during a package's install script ends the script, and npm tells of it: ${npm}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await routeRegistry(page, answer);
    await boot(page, 'terminal-signals-install', npm === 'rifty’s' ? 'fallback' : undefined);
    const manifest = '{"name":"app","version":"1.0.0"}';
    const sleeps = 'echo > "$npm_config_local_prefix/up.txt"; sleep 60; echo no';
    const rows = [
      ['dies', CTRL_C, 'SIGINT', 'node dies.cjs', []],
      ['dies', CTRL_BACKSLASH, 'SIGQUIT', 'node dies.cjs', []],
      ['listens', CTRL_C, 'SIGINT', 'node listens.cjs', ['npm error bye']],
      ['sleeps', CTRL_C, 'SIGINT', sleeps, []],
      ['sleeps', CTRL_BACKSLASH, 'SIGQUIT', sleeps, []],
    ] as const;
    try {
      await writeOwnerFile(
        page,
        '/scratch/job.cjs',
        `process.on('SIGINT', () => console.log('JOB HIT')).on('SIGQUIT', () => console.log('JOB HIT'));
        const look = () => require('node:fs').existsSync('up.txt') ? console.log('UP') : setTimeout(look, 50);
        look(); setInterval(() => {}, 1e3);`,
      );
      for (const [name, key, signal, command, output] of rows) {
        const row = `${name} ${signal}`;
        await writeOwnerFile(page, '/scratch/package.json', manifest);
        const run = await execLineKeys(
          page,
          `node job.cjs & npm install ${name}@1.0.0; echo "st=$?"; ls node_modules/${name}; jobs`,
          [{ after: 'UP', key }],
        );
        const out = run.out.replace(UNSEEN, '').replaceAll('\r', '');
        const errors = out
          .split('\n')
          .map((line) => line.replace(/^\^[C\\]/u, ''))
          .filter((line) => /^npm error (?!A complete log)/u.test(line));
        expect
          .soft(errors, `${row}: ${out}`)
          .toEqual([
            `npm error path /home/project/node_modules/${name}`,
            'npm error command failed',
            `npm error signal ${signal}`,
            `npm error command sh -c ${command}`,
            ...output,
          ]);
        expect.soft(out, row).toContain('st=1\n');
        expect.soft(out, row).toMatch(/No such file or directory[\s\S]*Running +node job\.cjs/u);
        expect.soft(out, row).not.toContain('JOB HIT');
        expect.soft(run.exit, row).toEqual({ code: 0, signal: null });
        expect.soft(await readOwnerFile(page, '/scratch/package.json'), row).toMatchObject({
          text: manifest,
        });
        const end = await execLine(page, 'kill %1; wait; rm up.txt; ps');
        expect.soft(end.out, row).not.toMatch(/ (node|npm|sh)\n/u);
      }
      // By `exec` the script is its program; npm 11.21.3 installs nothing even when that ends with 0.
      // rifty's runs a script in the Workbench's shell, no process of its own: it tells the signal.
      for (const [name, status, said] of [
        ['exec-zero', 1, ['npm error process terminated', 'npm error signal SIGINT']],
        [
          ...(['exec-four', 4] as const),
          [
            'npm error code 4',
            'npm error path /home/project/node_modules/exec-four',
            'npm error command failed',
            'npm error command sh -c exec node listens.cjs',
            'npm error bye',
          ],
        ],
      ] as const) {
        await writeOwnerFile(page, '/scratch/package.json', manifest);
        const line = `node job.cjs & npm install ${name}@1.0.0; echo "st=$?"; ls node_modules/${name}`;
        const run = await execLineKeys(page, line, [{ after: 'UP', key: CTRL_C }]);
        const out = run.out.replace(UNSEEN, '').replaceAll('\r', '').replace(/\^C/u, '');
        const errors = out
          .split('\n')
          .filter((each) => /^npm error (?!A complete log)/u.test(each));
        const original = npm === 'the original';
        const signalled = [
          `npm error path /home/project/node_modules/${name}`,
          'npm error command failed',
          'npm error signal SIGINT',
          'npm error command sh -c exec node listens.cjs',
          'npm error bye',
        ];
        expect.soft(errors, out).toEqual(original ? said : signalled);
        expect.soft(out, name).toContain(`st=${original ? status : 1}\n`);
        expect.soft(out, name).toContain('No such file or directory');
        expect.soft(await readOwnerFile(page, '/scratch/package.json'), name).toMatchObject({
          text: manifest,
        });
        await execLine(page, 'kill %1; wait; rm up.txt');
      }
      // The install a script line or a program started: the line ends by the key, as in bash.
      await writeOwnerFile(
        page,
        '/scratch/package.json',
        '{"name":"app","version":"1.0.0","scripts":{"setup":"npm install dies@1.0.0"}}',
      );
      await writeOwnerFile(
        page,
        '/scratch/prog.cjs',
        "require('node:child_process').spawnSync('npm', ['install', 'dies@1.0.0'], { stdio: 'inherit' });",
      );
      for (const line of ['npm run setup', 'node prog.cjs']) {
        const run = await execLineKeys(page, `node job.cjs & ${line}; echo no`, [
          { after: 'UP', key: CTRL_C },
        ]);
        expect.soft(run.exit, `${line}: ${run.out}`).toEqual(INTERRUPTED);
        expect.soft(run.out, line).not.toMatch(/^no\r?$|JOB HIT/mu);
        const end = await execLine(page, 'ls node_modules/dies; kill %1; wait; rm up.txt; ps');
        expect.soft(end.out, line).toContain('No such file or directory');
        expect.soft(end.out, line).not.toMatch(/ (node|npm|sh)\r?\n/u);
      }
    } finally {
      await closeOwner(page);
    }
  });

/** Each kind of `exec` and without, by the key, `timeout` and pid, against live Node (B43). */
const EXEC_ROWS: readonly {
  readonly line: string;
  readonly argv: readonly string[];
  readonly key?: { readonly key: string; readonly signal: 'SIGINT' | 'SIGQUIT' };
}[] = [
  ...CASES.map((name) => ({
    line: `node p-${name}.cjs`,
    argv: ['node', `p-${name}.cjs`],
    key: { key: CTRL_C, signal: 'SIGINT' as const },
  })),
  { line: 'node sync.cjs', argv: ['node', 'sync.cjs'], key: { key: CTRL_C, signal: 'SIGINT' } },
  // Not `no-exec` and `npm-exec`: an `sh` or npm with no listener ends at once of it and ends its
  // children with it (compat process.md, «the end of any other process … ends its descendants too»).
  ...['exec', 'exec-plain', 'exec-exec'].map((name) => ({
    line: `node p-${name}.cjs`,
    argv: ['node', `p-${name}.cjs`],
    key: { key: CTRL_BACKSLASH, signal: 'SIGQUIT' as const },
  })),
  ...(
    [
      ['TERM', 'exec'],
      ['TERM', 'exec-plain'],
      ['TERM', 'grandchild'],
      ['HUP', 'exec'],
    ] as const
  ).map(([signal, name]) => ({
    line: `timeout -s ${signal} 3 node p-${name}.cjs`,
    argv: ['timeout', '-s', signal, '3', 'node', `p-${name}.cjs`],
  })),
  ...[...BY_PID, 'timed-pid'].map((name) => ({
    line: `node ${name}.cjs`,
    argv: ['node', `${name}.cjs`],
  })),
];

test('a program `exec` put in its sh`s place ends as that program, whoever signals it', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const node = await limited(EXEC_ROWS, 8, ({ argv, key }) =>
    onExecNode(argv, key && { signal: key.signal, at: 'child up' }),
  );
  // The reading is the one this is about: the program caught it and ended with 4.
  expect(node[0]).toEqual({
    lines: ['child up', 'k: SIGINT', 'sh 4 null'],
    exit: { code: 4, signal: null },
  });
  await boot(page, 'terminal-signals-exec');
  try {
    for (const [name, text] of Object.entries(execFiles))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    await execLine(page, 'chmod +x node_modules/.bin/kbin');
    for (const [at, { line, key }] of EXEC_ROWS.entries()) {
      const run = await execLineKeys(page, line, key ? [{ after: 'child up', key: key.key }] : []);
      const end = node[at] as (typeof node)[number];
      const caret = key && (key.key === CTRL_C ? ['^C'] : ['^\\']);
      expect
        .soft({ lines: lines(run.out), exit: run.exit }, line)
        .toEqual({ lines: [...end.lines, ...(caret ?? [])].sort(), exit: end.exit });
    }
    // Declared (compat process.md): a `sh` file's `timeout` ends by the key, as before B43.
    const timed = `node p-${SH_FILE_TIMEOUT}.cjs`;
    const gnu = await onExecNode(timed.split(' '), { signal: 'SIGINT', at: 'child up' });
    expect(gnu.lines).toContain('sh 4 null');
    const ended = await execLineKeys(page, timed, [{ after: 'child up', key: CTRL_C }]);
    expect.soft(lines(ended.out), timed).toContain('sh null SIGINT');
    // The key while `sh` is still becoming the program: before the program listens, or after.
    const either = [
      { lines: ['P up', 'sh null SIGINT'], exit: { code: 8, signal: null } },
      { lines: ['P up', 'child up', 'k: SIGINT', 'sh 4 null'], exit: { code: 4, signal: null } },
    ];
    const during = { signal: 'SIGINT', at: 'P up', after: 0 } as const;
    // invariant: one of the two (Node, 19 and 1 of 20 runs); never both, a `sh` dead of it and a
    // program that heard it. parity: tests/browser-unit/terminal-signals.spec.ts
    expect(either).toContainEqual(await onExecNode(['node', 'during-group.cjs'], during));
    const run = await execLineKeys(page, 'node during-group.cjs', [{ after: 'P up', key: CTRL_C }]);
    expect
      .soft(
        either.map((end) => ({ ...end, lines: [...end.lines, '^C'].sort() })),
        'node during-group.cjs',
      )
      .toContainEqual({ lines: lines(run.out), exit: run.exit });
  } finally {
    await closeOwner(page);
  }
});
