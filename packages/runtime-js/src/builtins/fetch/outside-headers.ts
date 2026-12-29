/** What a browser carries outside of the headers `http.request` or a `net.Socket` wrote. */
import { NotImplementedError } from '@riftydev/io';
import { publicNodeProcess } from '../process-public.ts';
import { PROCESS_FDS } from '../stdio-fd-source.ts';
import { installFetchPlatformBindings } from './platform.ts';

/** The browser puts its own in place of the program's. */
const REPLACED = new Set(['origin', 'referer', 'sec-fetch-site']);
/** The browser sends none. */
const DROPPED = new Set([
  'accept-charset',
  'access-control-request-headers',
  'access-control-request-method',
  'access-control-request-private-network',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'set-cookie',
  'te',
  'via',
]);
const MEANING = new Map([
  ['cookie', ': a login kept in it does not reach the server'],
  [
    'expect',
    ": no 'continue' event comes, a client may wait for it (the AWS SDK for 6 s; its client's `requestHandler: { expectContinueHeader: false }` ends that)",
  ],
]);

/** By a process's fds, not its replaceable `stderr`: a no-COI project's commands share one process, each with its own. */
const warnedHeaders = new WeakMap<object, Set<string>>();

export function warnOnce(key: string, message: string, code = 'RIFTY_FETCH_HEADER'): void {
  const process = publicNodeProcess() as { [PROCESS_FDS]?: object };
  const program = process[PROCESS_FDS] ?? process;
  const warned = warnedHeaders.get(program) ?? new Set();
  warnedHeaders.set(program, warned);
  if (warned.has(key)) return;
  warned.add(key);
  try {
    installFetchPlatformBindings().emitWarning(message, { code });
  } catch {
    // Node says nothing here: a program whose `emitWarning` throws has its request all the same.
  }
}

/**
 * A header the browser takes from the program is told of once per name, process and thread: a dev server's
 * proxy passes on all a page sent, and its answer is still the one asked for. No word of what every
 * client sets and no answer depends on (`connection`, `accept-encoding`, `user-agent`, …) or a browser alone does
 * (other `sec-*`): the browser drops these itself. Refused: with what a server would read another message.
 */
export function outsideHeaders(
  caller: 'http.request' | 'net.Socket',
  url: URL,
  entries: Iterable<readonly [string, string]>,
): [string, string][] {
  const sent: [string, string][] = [];
  for (const [originalName, sentValue] of entries) {
    const name = originalName.toLowerCase();
    const value = sentValue.trim();
    const lost = (what: string): void => {
      if (value)
        warnOnce(name, `${caller}: the '${name}' header is not sent outside the sandbox: ${what}`);
    };
    if (name === 'host') {
      if (!ownHost(url, value))
        lost(`asked for '${value}', the browser sends '${url.host}', the URL's`);
    } else if (REPLACED.has(name)) lost('the browser sets its own');
    else if (DROPPED.has(name) || name.startsWith('proxy-') || overridesMethod(name, value))
      lost(`the browser sends none${MEANING.get(name) ?? ''}`);
    else if (
      value &&
      (name === 'trailer' ||
        name === 'upgrade' ||
        (name === 'transfer-encoding' && !/^chunked$/i.test(value)))
    )
      throw new NotImplementedError('http.request.headers', `${name}: ${value}`);
    else sent.push([originalName, sentValue]);
  }
  return sent;
}

/** An upgrade goes over the host's `WebSocket`: of the program's headers it takes the subprotocols. */
export function upgradeHeaders(url: string, headers: Readonly<Record<string, string>>): void {
  const target = new URL(url);
  for (const [name, sentValue] of Object.entries(headers)) {
    const value = sentValue.trim();
    if (!value || /^(accept-encoding|connection|upgrade|sec-websocket-.*|user-agent)$/.test(name))
      continue;
    if (name === 'host' && ownHost(target, value)) continue;
    const what =
      name === 'host'
        ? `asked for '${value}', the WebSocket sends '${target.host}', the URL's`
        : 'a WebSocket sends its own or none';
    warnOnce(
      `upgrade ${name}`,
      `http.request: the '${name}' header is not sent outside the sandbox: ${what}`,
    );
  }
}

function ownHost(url: URL, value: string): boolean {
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return [url.host, `${url.hostname}:${port}`].includes(value.toLowerCase());
}

/** The browser drops it for these methods alone. */
const overridesMethod = (name: string, value: string): boolean =>
  ['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name) &&
  value.split(',').some((method) => /^\s*(CONNECT|TRACE|TRACK)\s*$/i.test(method));
