/** What a browser carries outside of the headers `http.request` or a `net.Socket` wrote. */
import { NotImplementedError } from '@riftydev/io';
import { publicNodeProcess } from '../process-public.ts';
import { installFetchPlatformBindings } from './platform.ts';

/** The browser puts its own in place of the program's. */
const REPLACED = new Set(['origin', 'referer', 'user-agent']);
/** The browser sends none. */
const DROPPED = new Set([
  'accept-charset',
  'access-control-request-headers',
  'access-control-request-method',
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
  ['cookie', ': the server answers as to a visitor without a login'],
  [
    'expect',
    ": no 'continue' event comes, a client may wait for it (the AWS SDK for 6 s; its client's `requestHandler: { expectContinueHeader: false }` ends that)",
  ],
]);

/** By the `stderr` it is told on: a no-COI project's commands share one process, each with its own. */
const warnedHeaders = new WeakMap<object, Set<string>>();

export function warnOnce(key: string, message: string): void {
  const { stderr } = publicNodeProcess() as { stderr: object };
  const warned = warnedHeaders.get(stderr) ?? new Set();
  warnedHeaders.set(stderr, warned);
  if (warned.has(key)) return;
  warned.add(key);
  installFetchPlatformBindings().emitWarning(message, { code: 'RIFTY_FETCH_HEADER' });
}

/**
 * A header the browser takes from the program is told of once per name and process: a dev server's
 * proxy passes on all a page sent, and its answer is still the one asked for. No word of what every
 * client sets and no answer depends on (`connection`, `accept-encoding`, …) or a browser alone does
 * (`sec-*`): the browser drops these itself. Refused: with what a server would read another message.
 */
export function outsideHeaders(
  caller: 'http.request' | 'net.Socket',
  url: URL,
  entries: Iterable<readonly [string, string]>,
): [string, string][] {
  const sent: [string, string][] = [];
  for (const [originalName, value] of entries) {
    const name = originalName.toLowerCase();
    const lost = (what: string): void =>
      warnOnce(name, `${caller}: the '${name}' header is not sent outside the sandbox: ${what}`);
    if (name === 'host') {
      const port = url.port || (url.protocol === 'https:' ? '443' : '80');
      if (![url.host, `${url.hostname}:${port}`].includes(value.toLowerCase()))
        lost(`asked for '${value}', the browser sends '${url.host}', the URL's`);
    } else if (REPLACED.has(name)) lost('the browser sets its own');
    else if (DROPPED.has(name) || name.startsWith('proxy-') || overridesMethod(name, value))
      lost(`the browser sends none${MEANING.get(name) ?? ''}`);
    else if (
      name === 'trailer' ||
      name === 'upgrade' ||
      (name === 'transfer-encoding' && !/^chunked$/i.test(value))
    )
      throw new NotImplementedError('http.request.headers', `${name}: ${value}`);
    else sent.push([originalName, value]);
  }
  return sent;
}

/** The browser drops it for these methods alone. */
const overridesMethod = (name: string, value: string): boolean =>
  ['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name) &&
  /\b(CONNECT|TRACE|TRACK)\b/iu.test(value);
