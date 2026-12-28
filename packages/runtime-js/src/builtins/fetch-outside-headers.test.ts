import { afterEach, describe, expect, it, vi } from 'vitest';
import { outsideHeaders, upgradeHeaders } from './fetch/outside-headers.ts';
import { riftyProcess } from './process.ts';
import { captureProcessStdio } from './stdio-fd-source.ts';

const url = new URL('http://api.example/x');
const sent = (entries: [string, string][], to = url) => outsideHeaders('http.request', to, entries);

/** The browser rows, with real clients: tests/browser-unit/outside-headers.spec.ts. */
describe('headers of http.request outside the page', () => {
  const emitWarning = vi.spyOn(riftyProcess, 'emitWarning').mockImplementation(() => {});
  afterEach(() => {
    emitWarning.mockClear();
    // Each case is another program, as a no-COI command is.
    captureProcessStdio(riftyProcess);
  });

  it.each([
    ['trailer', 'x-sum'],
    ['upgrade', 'h2c'],
    ['transfer-encoding', 'gzip, chunked'],
  ])('refuses %s: %s', (name, value) => {
    expect(() => sent([[name, value]])).toThrow(
      `Not implemented: http.request.headers (${name}: ${value})`,
    );
  });

  it.each([
    ['Transfer-Encoding', 'chunked'],
    ['connection', 'keep-alive'],
    ['accept-encoding', 'gzip'],
    ['user-agent', 'npm/11'],
    ['sec-fetch-mode', 'cors'],
    ['Transfer-Encoding', ' Chunked '],
    ['Transfer-Encoding', ''],
    ['x-http-method-override', 'PATCH'],
    ['x-http-method-override', 'TRACE-EVENT'],
    ['x-own', '1'],
  ])('leaves %s: %s to the browser without a word', (name, value) => {
    expect(sent([[name, value]])).toEqual([[name, value]]);
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it.each(['cookie', 'origin', 'host', 'expect'])('says nothing of an empty %s', (name) => {
    expect(sent([[name, ' ']])).toEqual([]);
    upgradeHeaders(url.href, { [name]: '' });
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it('names what a WebSocket upgrade leaves behind, a secret without its value', () => {
    const own = { host: ' API.example ', connection: 'Upgrade', upgrade: 'websocket' };
    const secrets = { authorization: 'Bearer s3cret', cookie: 'sid=s3cret' };
    upgradeHeaders(url.href, { ...own, ...secrets, 'sec-websocket-key': 'k' });
    upgradeHeaders('http://api.example/x', { host: 'localhost:5173' });
    sent([['cookie', 'sid=s3cret']]);
    const told = emitWarning.mock.calls.map(([message]) => String(message));
    expect(told.map((text) => text.match(/'([\w-]+)' header/)?.[1])).toEqual([
      'authorization',
      'cookie',
      'host',
      'cookie',
    ]);
    expect(told.join()).not.toContain('s3cret');
  });

  it('tells of a method override the browser takes', () => {
    expect(sent([['X-HTTP-Method', 'get, trace']])).toEqual([]);
    expect(emitWarning).toHaveBeenCalledTimes(1);
  });

  it.each(['cookie', 'origin', 'referer', 'expect', 'te', 'proxy-connection'])(
    'tells of %s once and sends the rest',
    (name) => {
      const entries: [string, string][] = [
        [name, '1'],
        ['x-own', '1'],
      ];
      for (const _ of [1, 2]) expect(sent(entries)).toEqual([['x-own', '1']]);
      expect(emitWarning).toHaveBeenCalledTimes(1);
      expect(emitWarning.mock.calls[0]?.[0]).toContain(`http.request: the '${name}' header`);
    },
  );

  it('sends the request of a program that replaced its stderr or emitWarning', () => {
    const { stderr } = riftyProcess;
    try {
      for (const broken of [undefined, null, 'text']) {
        Object.defineProperty(riftyProcess, 'stderr', { get: () => broken, configurable: true });
        expect(sent([['cookie', '1']])).toEqual([]);
      }
    } finally {
      Object.defineProperty(riftyProcess, 'stderr', { value: stderr, writable: true });
    }
    expect(emitWarning).toHaveBeenCalledTimes(1);
    emitWarning.mockImplementationOnce(() => {
      throw new Error('no warnings');
    });
    expect(sent([['origin', 'http://o']])).toEqual([]);
  });

  it.each([
    ['http://api.example/x', 'api.example', false],
    ['http://api.example/x', ' API.example:80 ', false],
    ['https://api.example/x', 'api.example:443', false],
    ['http://api.example:81/x', 'api.example:81', false],
    ['http://api.example:81/x', 'api.example', true],
    ['http://api.example/x', 'localhost:5173', true],
  ])('%s with Host: %s', (to, host, told) => {
    expect(sent([['Host', host]], new URL(to))).toEqual([]);
    expect(emitWarning.mock.calls.map(([message]) => message)).toEqual(
      told
        ? [
            `http.request: the 'host' header is not sent outside the sandbox: asked for '${host}', the browser sends '${new URL(to).host}', the URL's`,
          ]
        : [],
    );
  });
});
