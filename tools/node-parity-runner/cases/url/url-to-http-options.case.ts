/** `url.urlToHttpOptions`: the options `http.request(url)` is given, and its argument check. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { urlToHttpOptions } = require('node:url');
    const show = (url) => { const o = urlToHttpOptions(url); console.log(Object.getPrototypeOf(o), JSON.stringify(o), Object.keys(o).join()); };
    show(new URL('https://a%40b:c%3Ad@example.com:8443/p/a?q=1&r=%20#h'));
    show(new URL('http://[::1]/'));
    show(new URL('http://example.com:80'));
    show(new URL('http://user@example.com'));
    show(new URL('file:///tmp/x'));
    show(Object.assign(new URL('http://e.com/'), { agent: 'mine', path: 'lost' }));
    show({ hostname: 'h', pathname: '/p' });
    show([]);
    show(function named() {});
    for (const bad of [undefined, null, 'http://a/', 1, Symbol('s')])
      try { urlToHttpOptions(bad); } catch (error) { console.log(error.name, error.code, error.message); }
    try { urlToHttpOptions(new URL('http://%zz@a/')); } catch (error) { console.log(error.name, error.message); }
  `,
};

export default c;
