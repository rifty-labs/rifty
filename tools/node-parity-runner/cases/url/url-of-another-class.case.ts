import type { ParityCase } from '../../src/types.ts';

// jsdom's `URL` is a class of its own: Node tells a URL by its properties, not by its class.
export default {
  kind: 'http',
  code: `
    const fs = require('node:fs');
    const http = require('node:http');
    const path = require('node:path');
    const { once } = require('node:events');
    const { pathToFileURL } = require('node:url');
    class PageURL {
      #url;
      constructor(url) { this.#url = new URL(url); }
      get href() { return this.#url.href; }
      get protocol() { return this.#url.protocol; }
      get username() { return this.#url.username; }
      get password() { return this.#url.password; }
      get hostname() { return this.#url.hostname; }
      get port() { return this.#url.port; }
      get pathname() { return this.#url.pathname; }
      get search() { return this.#url.search; }
      get hash() { return this.#url.hash; }
    }
    const row = async (name, run) => {
      try { console.log(name, await run()); } catch (e) { console.log(name, 'throws', e.name, e.code, e.message); }
    };
    (async () => {
      const file = path.resolve('page url.txt');
      const url = new PageURL(pathToFileURL(file));
      await row('write', () => fs.writeFileSync(url, 'abc'));
      await row('read', () => fs.readFileSync(url, 'utf8'));
      await row('exists', () => fs.existsSync(url));
      await row('promises', () => fs.promises.readFile(url, 'utf8'));
      await row('unlink', () => fs.unlinkSync(url));
      await row('http: to fs', () => fs.readFileSync(new PageURL('http://a/b')));
      // Options that look like a URL are one.
      for (const extra of [{ host: 'localhost' }, { hostname: 'localhost', pathname: '/a' }])
        await row('options', () => {
          const req = http.request({ href: 'http://localhost/a', protocol: 'http:', agent: false, ...extra });
          req.on('error', () => {});
          req.destroy();
          return req.path;
        });
      const server = http.createServer((req, res) => res.end(req.url)).listen(0, '127.0.0.1');
      await once(server, 'listening');
      await row('http.get', async () => {
        const [res] = await once(http.get(new PageURL('http://127.0.0.1:' + server.address().port + '/a?b#c'), { agent: false }), 'response');
        let body = '';
        for await (const chunk of res) body += chunk;
        return body;
      });
      server.close();
    })();
  `,
} satisfies ParityCase;
