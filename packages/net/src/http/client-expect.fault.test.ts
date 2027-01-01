/**
 * `Expect: 100-continue` to the outside: a browser sends nothing before the body is whole and tells of
 * no 100. A program that waits for it (`'continue'` or `'information'`) is refused after 10 s; one that
 * sends its body anyway is not. Real clock; the network is replaced at `fetch` only.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { listPorts, unregisterPort } from '../registry.ts';
import { request } from './client.ts';
import { createServer } from './server.ts';

interface Row {
  cont?: boolean;
  info?: boolean;
  once?: boolean;
  late?: boolean;
  expect?: false;
  /** Written at once: the body has begun. */
  part?: true;
  /** Without a body, ended after its answer: it goes out at once. */
  get?: true;
  endAt?: number;
  removeAt?: number;
}

const REFUSED = 'NotImplementedError http.request.expect';
const SENT = '200 ok, sent';
const ROWS: Record<string, [Row, string]> = {
  continue: [{ cont: true }, REFUSED],
  information: [{ info: true }, REFUSED],
  both: [{ cont: true, info: true }, REFUSED],
  'information once': [{ info: true, once: true }, REFUSED],
  'information after flushHeaders': [{ info: true, late: true }, REFUSED],
  'information, ended at once': [{ info: true, endAt: 0 }, SENT],
  'information, ended at 9 s': [{ info: true, endAt: 9_000 }, SENT],
  'information removed at 5 s, ended at 12 s': [
    { info: true, removeAt: 5_000, endAt: 12_000 },
    SENT,
  ],
  'information, part written, ended at 12 s': [{ info: true, part: true, endAt: 12_000 }, SENT],
  'GET, information, answered at 12 s': [{ get: true, info: true }, '200 ok'],
  'GET, continue, answered at 12 s': [{ get: true, cont: true }, '200 ok'],
  'continue, own fallback at 6 s': [{ cont: true, endAt: 6_000 }, SENT],
  'no Expect, information, ended at 12 s': [{ expect: false, info: true, endAt: 12_000 }, SENT],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const port of listPorts()) unregisterPort(port);
});

/** Its text, once it ended. */
function read(stream: { on(event: string, listener: (part?: unknown) => void): unknown }) {
  return new Promise<string>((resolve) => {
    let text = '';
    stream.on('data', (part) => {
      text += String(part);
    });
    stream.on('end', () => resolve(text));
  });
}

const status = (info: unknown): number => (info as { statusCode: number }).statusCode;

interface Told {
  last: string;
  at: number;
  errors: number;
  closes: number;
}

function ask(url: string, row: Row, t0: number): Promise<Told> {
  return new Promise((done) => {
    const told: Told = { last: 'hangs', at: 0, errors: 0, closes: 0 };
    const over = (last: string) => {
      told.last = last;
      told.at = performance.now() - t0;
    };
    const headers: Record<string, string | number> = row.get ? {} : { 'Content-Length': 4 };
    if (row.expect !== false) headers.Expect = '100-continue';
    const req = request(url, { method: row.get ? 'GET' : 'POST', headers }, async (res) => {
      over(`${res.statusCode} ${await read(res)}`);
      if (row.get) req.end();
    });
    let ended = false;
    const go = () => {
      if (!ended) req.end(row.part ? 'dy' : 'body');
      ended = true;
    };
    const onInfo = (info: unknown) => status(info) === 100 && go();
    req.on('error', (error) => {
      told.errors++;
      const { name, feature } = error as Error & { feature?: string };
      over(`${name} ${feature}`);
    });
    req.on('close', () => {
      told.closes++;
      setTimeout(() => done({ ...told }), 50);
    });
    if (row.cont) req.on('continue', go);
    if (row.info && !row.late) req[row.once ? 'once' : 'on']('information', onInfo);
    if (row.part) req.write('bo');
    req.flushHeaders();
    if (row.late) req.on('information', onInfo);
    if (row.removeAt) setTimeout(() => req.removeListener('information', onInfo), row.removeAt);
    if (row.endAt === 0) go();
    else if (row.endAt) setTimeout(go, row.endAt);
    setTimeout(() => {
      done({ ...told });
      req.destroy();
    }, 16_000).unref();
  });
}

it("outside, a wait for 100 by 'continue' or 'information' is refused at 10 s; a body sent anyway goes", async () => {
  vi.stubGlobal('location', new URL('http://localhost:5173/'));
  const rows = Object.entries(ROWS);
  const bodies = rows.filter(([, [, outcome]]) => outcome === SENT).length;
  const sent = new Map<string, number>();
  let last!: () => void;
  const allSent = new Promise<void>((resolve) => {
    last = resolve;
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const body = init?.body as ArrayBuffer | undefined;
    if (body) sent.set(new URL(String(url)).pathname, body.byteLength);
    if (sent.size === bodies) last();
    // The slow answer: after the last body, at 12 s.
    if (!body) await allSent;
    return new Response('ok');
  });
  const t0 = performance.now();
  const told = await Promise.all(
    rows.map(([, [row]], i) => ask(`http://upload.example.test/${i}`, row, t0)),
  );
  const got = told.map(({ last }, i) => {
    const body = sent.get(`/${i}`);
    return `${last}${body === 4 ? ', sent' : body === undefined ? '' : ` ${body}`}`;
  });
  expect(Object.fromEntries(rows.map(([name], i) => [name, got[i]]))).toEqual(
    Object.fromEntries(rows.map(([name, [, outcome]]) => [name, outcome])),
  );
  for (const [i, { at, errors, closes }] of told.entries()) {
    const [name, [, outcome]] = rows[i] as (typeof rows)[number];
    expect(errors, name).toBe(outcome === REFUSED ? 1 : 0);
    expect(closes, name).toBe(1);
    // The documented 10 s (exact: `strict-clock.test.ts`); past 16 s it `hangs`.
    if (outcome === REFUSED) expect(at, name).toBeGreaterThanOrEqual(10_000);
  }
}, 40_000);

it("to a server of the project the 100 is real: 'continue' and 'information' come, the body goes", async () => {
  const server = createServer(async (req, res) => {
    res.end(`got ${await read(req)}`);
  });
  await new Promise<void>((resolve) => server.listen(4871, resolve));
  const heard: string[] = [];
  const answer = await new Promise<string>((resolve) => {
    const headers = { Expect: '100-continue', 'Content-Length': 4 };
    const req = request('http://localhost:4871/', { method: 'POST', headers }, async (res) => {
      resolve(`${res.statusCode} ${await read(res)}`);
    });
    req.on('continue', () => heard.push('continue'));
    req.on('information', (info) => {
      heard.push(`information ${status(info)}`);
      req.end('body');
    });
    req.flushHeaders();
  });
  server.close();
  expect({ heard, answer }).toEqual({
    heard: ['continue', 'information 100'],
    answer: '200 got body',
  });
});
