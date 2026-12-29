- `require('http2')` and `dns.getDefaultResultOrder()` read no file: Vite 7, Vite 8 and Vitest start with one request
  less. `http2.constants` is as Node's: the 13 names a program does not enumerate are there, it takes a new one, and a
  child in the same realm has its own. `Object.keys(require('http2'))` is in Node's order.
