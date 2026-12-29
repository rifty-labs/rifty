import http from 'node:http';

export const app = (req, res) => {
  let body = '';
  req.on('data', (part) => {
    body += part;
  });
  req.on('end', () => res.end(`${req.method} ${req.url} ${body}`));
};

export const listen = (server) =>
  new Promise((up) => server.listen(0, '127.0.0.1', () => up(server.address().port)));

export const ask = (port, path, body, agent) =>
  new Promise((done, failed) => {
    const method = body ? 'POST' : 'GET';
    const req = http.request({ port, path, method, agent }, (res) => {
      let text = '';
      res.on('data', (part) => {
        text += part;
      });
      res.on('end', () => done(`${res.statusCode} ${text}`));
    });
    req.on('error', failed).end(body);
  });
