/** Tests: one exchange of a real server. The handler has run; nothing is written yet. */
import { serveRequest } from '../net.ts';
import { responseOf } from '../port-exchange.ts';
import type { IncomingMessage, ServerResponse } from './node-messages.ts';
import { createServer } from './server.ts';

export function exchange(request = new Request('http://localhost/x')): {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly reply: Promise<Response>;
} {
  let req!: IncomingMessage;
  let res!: ServerResponse;
  const server = createServer((incoming, outgoing) => {
    req = incoming;
    res = outgoing;
  });
  const reply = Promise.resolve(server[serveRequest](request)).then(responseOf);
  reply.catch(() => {});
  return { req, res, reply };
}
