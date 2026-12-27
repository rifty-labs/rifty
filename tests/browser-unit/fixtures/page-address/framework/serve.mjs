import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequestListener } from '@react-router/node';
import * as build from './build/server/index.js';

const app = createRequestListener({ build });
createServer((req, res) => {
  const file = `./build/client${new URL(req.url, 'http://localhost').pathname}`;
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return app(req, res);
  res.setHeader('content-type', 'text/javascript');
  createReadStream(file).pipe(res);
}).listen(3000);
