/** A request of a preview page whose answer comes while a debugger pauses the host's page: COI and no-COI. */
import type { Page } from '@playwright/test';

const loopbackUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/net/src/cross-realm/loopback.ts`;

/** Of the handler `(req, res)` of `server`, a `node:http` one; `ran` is an array. */
export const slowRoute = `if (req.url === '/ran') return res.end(String(ran.splice(0)));
  if (req.url === '/slow') {
    ran.push(req.method);
    req.resume().on('end', () => setTimeout(() => res.end('done'), 1000));
    return;
  }
  if (req.url === '/closes') {
    server.close();
    setTimeout(() => res.end('done'), 1000);
    return;
  }`;

/** `ran`: what the server ran for it. */
export const pausedAnswers = [
  { method: 'GET', status: 200, text: 'done', ran: 'GET' },
  { method: 'POST', status: 200, text: 'done', ran: 'POST' },
];
/** Of a page that may start no Worker: it loses the answer. */
export const lostAnswers = [
  { method: 'GET', status: 200, text: 'done', ran: 'GET,GET' },
  { method: 'POST', status: 502, text: 'socket hang up', ran: 'POST' },
];

/** `host`: the page that bridges `port`; `url`: a page of the program. */
export async function answerInPause(
  host: Page,
  url: string,
  port: number,
  method: string,
  path = '/slow',
) {
  // A tab of its own: a pause of the host does not hold it.
  const tab = await host.context().newPage();
  await tab.goto(new URL(url, host.url()).href);
  const names = await host.evaluate(
    async ([url, port]) => {
      const { portName, exchangeName } = await import(/* @vite-ignore */ url);
      return { port: portName(port) as string, exchange: exchangeName('') as string };
    },
    [loopbackUrl, port] as const,
  );
  const debug = await host.context().newCDPSession(host);
  await debug.send('Debugger.enable');
  const paused = new Promise((resolve) => debug.once('Debugger.paused', resolve));
  /** Of the slow request. Its answer is a second away: whoever hears the request has time to pause, or to listen. */
  const hears = async ({
    port,
    exchange,
    path,
    pause,
  }: typeof names & { path: string; pause: boolean }) => {
    const next = (name: string, is: (frame: Record<string, unknown>) => unknown) => {
      const channel = new BroadcastChannel(name);
      return new Promise<Record<string, unknown>>((resolve) => {
        channel.onmessage = ({ data }) => {
          if (!is(data)) return;
          channel.close();
          resolve(data);
        };
      });
    };
    const { requestId } = await next(port, ({ url }) => String(url).endsWith(path));
    // biome-ignore lint/suspicious/noDebugger: the pause under test
    if (pause) debugger;
    else await next(exchange + requestId, ({ type }) => type === 'head');
  };
  const held = host.evaluate(hears, { ...names, path, pause: true });
  const answered = tab.evaluate(hears, { ...names, path, pause: false });
  // Both listen: a page answers in turn.
  await Promise.all([host.evaluate(() => 0), tab.evaluate(() => 0)]);
  const seen = tab.evaluate(
    async ([path, method]) => {
      const answer = await fetch(path, { method });
      const said = { status: answer.status, text: await answer.text() };
      return path === '/slow' ? { ...said, ran: await (await fetch('/ran')).text() } : said;
    },
    [path, method] as const,
  );
  await paused;
  await answered;
  await debug.send('Debugger.resume');
  await held;
  return seen;
}
