// Requests Node fails too (`site.invalid` has no address), in rifty's words; a site without CORS: no-cors.mjs.
process.removeAllListeners('warning');
const told = [];
process.on('warning', ({ code, message }) => told.push(`${code} ${message}`));
const failure = async (url, init) => {
  const { name, message, cause } = await fetch(url, init).catch((error) => error);
  return [name, message, cause.code, cause.message].join(' | ');
};
for (const path of ['', 'again?key=1']) console.log(await failure(`https://site.invalid/${path}`));
console.log(await failure('https://site.invalid/', { redirect: 'error' }));
for (const url of ['file:///tmp/x.wasm', 'foo:bar']) console.log(url, await failure(url));
const mine = new TypeError('mine');
const own = new AbortController();
const asked = fetch('https://site.invalid/late', { signal: own.signal });
own.abort(mine);
console.log(await asked.catch((error) => (error === mine ? 'my reason' : error)));
console.log(told.join('\n'));
