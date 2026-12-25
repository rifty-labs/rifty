import { Buffer } from 'node:buffer';
import { type ServerResponse as NodeResponse, createServer, get } from 'node:http';
import { setImmediate as turn } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { exchange } from './exchange.fixture.ts';
import type { ServerResponse } from './node-messages.ts';

const chunks: Record<string, unknown> = {
  string: '4142',
  empty: '',
  buffer: Buffer.from('AB'),
  view: Uint8Array.of(65, 66),
  foreign: runInNewContext('Uint8Array.of(65, 66)'),
  forged: { [Symbol.toStringTag]: 'Uint8Array' },
  clamped: new Uint8ClampedArray(2),
  null: null,
  absent: undefined,
};
const encodings = {
  utf8: 'utf8',
  hex: 'hex',
  buffer: 'buffer',
  zero: 0,
  bad: 'bogus',
  number: 123,
  object: {},
  absent: undefined,
};

function exercise(
  res: NodeResponse | ServerResponse,
  method: 'write' | 'end',
  state: string,
  chunk: unknown,
  encoding: unknown,
  callback: string,
): string[] {
  const events: string[] = [];
  const done = (err?: NodeJS.ErrnoException) => events.push(`cb ${err?.code ?? 'ok'}`);
  res.on('error', (err: NodeJS.ErrnoException) => events.push(`error ${err.code}`));
  res.on('finish', () => events.push('finish'));
  res.on('close', () => events.push('close'));
  if (state === 'no body') res.statusCode = 204;
  if (state === 'ended') res.end();
  if (state === 'destroyed') res.destroy();
  const args = encoding === undefined && callback === 'function' ? [chunk] : [chunk, encoding];
  if (callback !== 'absent') args.push(callback === 'function' ? done : {});
  try {
    const result = Reflect.apply(res[method], res, args);
    events.push(result === res ? 'this' : String(result));
    events.push(`ended ${res.writableEnded}`);
    if (method === 'write' && !res.writableEnded && !res.destroyed) res.end();
  } catch (err) {
    events.push(`throw ${(err as NodeJS.ErrnoException).code}`);
    // Invalid encoding can leave a partial HTTP frame on Node's socket.
    if (!res.writableEnded && !res.destroyed) res.destroy();
  }
  return events;
}

function* cases() {
  for (const method of ['write', 'end'] as const)
    for (const state of ['live', 'no body', 'ended', 'destroyed'])
      for (const [kind, chunk] of Object.entries(chunks))
        for (const [label, encoding] of Object.entries(encodings))
          for (const cb of ['function', 'object', 'absent'])
            yield {
              name: [method, state, kind, label, cb].join(' '),
              args: [method, state, chunk, encoding, cb] as const,
            };
}

it('matches live Node response arguments, terminal refusal and delivered bytes', async () => {
  let handle!: (res: NodeResponse) => void;
  const server = createServer((_req, res) => handle(res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address();
  if (!port || typeof port === 'string') throw Error('missing port');
  try {
    for (const { name, args } of cases()) {
      let expected!: string[];
      handle = (res) => {
        expected = exercise(res, ...args);
      };
      const body = await new Promise<string | undefined>((resolve) => {
        get({ host: '127.0.0.1', port: port.port, agent: false }, (res) => {
          const bytes: Buffer[] = [];
          res.on('data', (b) => bytes.push(b));
          res.on('end', () => resolve(Buffer.concat(bytes).toString('hex')));
          res.on('error', () => resolve(undefined));
        }).on('error', () => resolve(undefined));
      });
      const { res, reply } = exchange();
      const actual = exercise(res, ...args);
      await turn();
      if (body !== undefined) {
        expected.push(`bytes ${body}`);
        if (res.writableFinished) {
          const bytes = await (await reply).arrayBuffer();
          actual.push(`bytes ${Buffer.from(bytes).toString('hex')}`);
        }
      }
      expect(actual, name).toEqual(expected);
    }
  } finally {
    server.close();
  }
}, 30000);
