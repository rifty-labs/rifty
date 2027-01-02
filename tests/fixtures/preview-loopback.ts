import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { type Server, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from '@playwright/test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** A page of one port and the API of another, of one program (C72). */
export const previewLoopbackFiles = {
  'main.cjs': read('./preview-loopback/main.cjs'),
  'page.js': read('./preview-loopback/page.js'),
  'hosts.cjs': read('./loopback-spellings/hosts.cjs'),
};

export interface LoopbackAnswer {
  readonly rows: Record<string, string>;
  readonly seen: Record<string, string[]>;
}

/** The ports of the page's query other than the program's: `n` nobody's, `q` a server of the machine, `c` closed. */
export interface OtherPorts {
  readonly n: number;
  readonly q: number;
  readonly c: number;
}

export const pageQuery = (a: number, b: number, { n, q, c }: OtherPorts, preview = false) =>
  `?a=${a}&b=${b}&n=${n}&q=${q}&c=${c}${preview ? '&preview' : ''}`;

/** Every wait here ends well before a test's: its `finally` stops the server in any outcome. */
const UP_MS = 20_000;
const ANSWER_MS = 60_000;

export async function loopbackAnswer(page: Page): Promise<LoopbackAnswer> {
  await page.waitForFunction('globalThis.result !== undefined', undefined, { timeout: ANSWER_MS });
  return (await page.evaluate('result')) as LoopbackAnswer;
}

/** A port nobody listens on, now. */
export function freePort(): Promise<number> {
  return new Promise((done) => {
    const server: Server = createServer().listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
}

/**
 * The program under real Node, a child of this process: not detached, so nothing of it outlives the test; `stop`
 * ends it, as does its own bound. Ports below 32768, where no outgoing connection lands (`traps.md`,
 * host-oracle-ephemeral-port); taken ones: others.
 */
async function serveInNode(file: string): Promise<{ ports: [number, number]; stop(): void }> {
  let said = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const first = 20_000 + Math.floor(Math.random() * 12_000);
    const ports: [number, number] = [first, first + 1];
    const child = spawn(process.execPath, [file, ...ports.map(String)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Also where the runner ends this process before a `finally` came.
    const stop = () => {
      process.off('exit', stop);
      child.kill('SIGKILL');
    };
    process.once('exit', stop);
    said = '';
    const state = await new Promise<'up' | 'taken' | 'ended' | 'late'>((resolve) => {
      const late = setTimeout(resolve, UP_MS, 'late');
      const end = (state: 'up' | 'taken' | 'ended') => {
        clearTimeout(late);
        resolve(state);
      };
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('up')) end('up');
      });
      child.stderr.on('data', (chunk) => {
        said += chunk;
        if (said.includes('EADDRINUSE')) end('taken');
      });
      child.once('exit', () => end('ended'));
    });
    if (state === 'up') return { ports, stop };
    stop();
    if (state !== 'taken') throw new Error(`${file} did not listen (${state}):\n${said}`);
  }
  throw new Error(`${file} found no free port:\n${said}`);
}

/** The same page of real Node servers in the same browser. */
export async function previewLoopbackInNode(
  browser: Browser,
  others: OtherPorts,
): Promise<LoopbackAnswer> {
  const file = fileURLToPath(new URL('./preview-loopback/main.cjs', import.meta.url));
  const { ports, stop } = await serveInNode(file);
  const [a, b] = ports;
  try {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(`http://localhost:${a}/${pageQuery(a, b, others)}`, { timeout: UP_MS });
      return await loopbackAnswer(page);
    } finally {
      await context.close();
    }
  } finally {
    stop();
  }
}

/**
 * Node's answer as the preview gives it: what compat "Whose request a server of the preview is told" declares. No
 * CORS: an answer without its headers is read, a header it does not expose too, the type is `basic`, no `OPTIONS`
 * goes first; a request another port sent back to the page's own says `same-origin`, no `Origin` and, on a site with
 * TLS, the page's path. `*.localhost` is the user's machine (ADR-0676): the witness answers there.
 */
export function previewLoopbackInPreview(node: LoopbackAnswer, tls = false): LoopbackAnswer {
  const rows = { ...node.rows };
  const seen = { ...node.seen };
  const declared: [string, string, string][] = [
    ['no-cors-headers', 'TypeError', '200 B /n'],
    ['exposed', 'null', 'seen'],
    ['type', 'cors', 'basic'],
  ];
  for (const [k, inNode, here] of declared)
    rows[k] = rows[k] === inNode ? here : `Node: ${rows[k]}`;
  seen.preflight = (seen.preflight ?? []).filter((line) => !line.startsWith('OPTIONS '));
  const back = seen['redirect-back-2']?.[0];
  if (back !== undefined)
    seen['redirect-back-2'] = [
      back.replace(/ null (\S+) (.*) same-site /, ` - $1${tls ? '?' : ''} $2 same-origin `),
    ];
  const hosts = Object.keys(rows).filter((k) => k.startsWith('spelling '));
  for (const [k, id] of [
    ['sub-localhost', 'sub-localhost'],
    ...hosts.map((k, i) => [k, `s${i}`]),
  ] as const) {
    if (!/\.localhost$/.test(k) && k !== 'sub-localhost') continue;
    rows[k] = rows[k] === '200 B /api' ? '200 witness' : `Node: ${rows[k]}`;
    delete seen[id];
  }
  return { rows, seen };
}

/** What of the page's requests to the program's ports the machine hears: those by `*.localhost`. */
export function machineNames({ rows }: LoopbackAnswer): string[] {
  const ids = Object.keys(rows).flatMap((k, _, all) =>
    k === 'sub-localhost'
      ? [k]
      : /^spelling .*\.localhost$/.test(k)
        ? [`s${all.filter((x) => x.startsWith('spelling ')).indexOf(k)}`]
        : [],
  );
  return ids.map((id) => `GET /api?k=${id} HTTP/1.1`).sort();
}
