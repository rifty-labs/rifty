import http from 'node:http';

/** One request over `node:http`: status and body, the body sent as JSON. */
export const get = (port, path, body) =>
  new Promise((resolve, reject) => {
    const headers = body ? { 'content-type': 'application/json' } : {};
    const req = http.request(
      { port, path, agent: false, method: body ? 'POST' : 'GET', headers },
      (res) => {
        let text = '';
        res
          .on('data', (chunk) => {
            text += chunk;
          })
          .on('end', () => resolve(`${res.statusCode} ${text}`));
      },
    );
    req.on('error', reject).end(body && JSON.stringify(body));
  });
