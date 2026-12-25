import http from 'node:http';
import * as Sentry from '@sentry/node';

// The span is Sentry's own: this file opens none.
const server = http.createServer((_, response) => response.end(String(!!Sentry.getActiveSpan())));
server.listen(0, async () => {
  const response = await fetch(`http://localhost:${server.address().port}/`);
  console.log('span', await response.text());
  server.close();
});
