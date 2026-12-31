// A dev server's proxy to a host outside passes on what the page sent it.
import { once } from 'node:events';
import http from 'node:http';
import express from 'express';
import { createApp, eventHandler, proxyRequest, toNodeListener } from 'h3';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createServer } from 'vite';

const [target] = process.argv.slice(2);

/** Chromium 148's, of a same-origin `fetch()` of the page. */
const pageHeaders = (port, method) => ({
  host: `localhost:${port}`,
  connection: 'keep-alive',
  'sec-ch-ua-platform': '"Linux"',
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/148.0.0.0 Safari/537.36',
  accept: '*/*',
  'sec-ch-ua': '"Chromium";v="148", "Not/A)Brand";v="99"',
  'sec-ch-ua-mobile': '?0',
  ...(method === 'POST'
    ? { origin: `http://localhost:${port}`, 'content-type': 'text/plain', 'content-length': '4' }
    : {}),
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
  'sec-fetch-dest': 'empty',
  referer: `http://localhost:${port}/`,
  'accept-encoding': 'gzip, deflate, br, zstd',
  'accept-language': 'en-US,en;q=0.9',
  cookie: 'sid=1',
});

const ask = (port, method) =>
  new Promise((resolve, reject) => {
    const headers = pageHeaders(port, method);
    const asked = http.request({ port, path: '/api/x', method, headers }, async (res) => {
      let body = '';
      for await (const part of res) body += part;
      resolve(`${res.statusCode} ${body}`);
    });
    asked.on('error', reject).end(method === 'POST' ? 'body' : undefined);
  });

const listen = async (listener) => {
  const server = http.createServer(listener);
  await once(server.listen(0), 'listening');
  return server.address().port;
};
const vite = async (proxy) => {
  const server = await createServer({
    configFile: false,
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
    server: { port: 0, hmr: false, watch: null, proxy: { '/api': proxy } },
  });
  await server.listen();
  return server.httpServer.address().port;
};
const middleware = (options) =>
  listen(express().use('/api', createProxyMiddleware({ target, ...options })));
/** What Nitro's and Nuxt's `routeRules: { '/api/**': { proxy } }` run: over `fetch`, not `http.request`. */
const h3 = () =>
  listen(toNodeListener(createApp().use(eventHandler((event) => proxyRequest(event, target)))));

for (const [name, start] of Object.entries({
  'vite, a string': () => vite(target),
  'vite, { target }': () => vite({ target }),
  'vite, changeOrigin': () => vite({ target, changeOrigin: true }),
  'http-proxy-middleware': () => middleware(),
  'http-proxy-middleware, changeOrigin': () => middleware({ changeOrigin: true }),
  h3,
})) {
  const port = await start();
  for (const method of ['GET', 'POST']) console.log(`${name}: ${await ask(port, method)}`);
}
process.exit();
