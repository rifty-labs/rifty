/** `WebAssembly.compileStreaming` and `instantiateStreaming`: sources, refusals, bodies that fail. */
export const wasmStreamingProgram = `
const http = require('node:http');
const EMPTY = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
// (import "m" "f" (func))
const IMPORTS = Buffer.from('0061736d01000000010401600000020701016d01660000', 'hex');
const WASM = { 'Content-Type': 'application/wasm' };
const of = (body, headers = WASM, status = 200) => new Response(body, { headers, status });
const streamOf = (source) => of(new ReadableStream(source));
const say = (name, promise) => promise.then(
  (value) => console.log(name, Object.prototype.toString.call(value), Object.keys(value).join()),
  (error) => console.log(name, error.name, error.code, error.message),
);
(async () => {
  const { compileStreaming, instantiateStreaming } = WebAssembly;
  for (const make of [() => EMPTY, () => new Blob([EMPTY]), () => new Response(EMPTY).body])
    await say('body', compileStreaming(of(make())));
  await say('clone', compileStreaming(of(EMPTY).clone()));
  await say('promise', compileStreaming(Promise.resolve(of(EMPTY))));
  await say('thenable', compileStreaming({ then(resolve) { resolve(of(EMPTY)); } }));
  await say('subclass', compileStreaming(new (class extends Response {})(EMPTY, { headers: WASM })));
  await say('imports', instantiateStreaming(of(IMPORTS), { m: { f() {} } }));
  const { module, instance } = await instantiateStreaming(of(EMPTY));
  console.log(module instanceof WebAssembly.Module, instance instanceof WebAssembly.Instance);

  for (const [name, imports] of Object.entries({ none: undefined, empty: {}, wrong: { m: { f: 1 } }, number: 1, null: null }))
    await say('imports ' + name, instantiateStreaming(of(IMPORTS), imports));
  const lost = Promise.reject(new Error('source'));
  await say('imports first', instantiateStreaming(lost, 1));
  await say('not read', lost);
  for (const source of [undefined, 1, 'x', { headers: new Headers(WASM), ok: true, body: null }]) {
    await say('source', compileStreaming(source));
    await say('source', instantiateStreaming(source, {}));
  }
  await say('rejected', compileStreaming(Promise.reject(new Error('of the source'))));
  for (const type of ['application/wasm;charset=UTF-8', 'Application/WASM', 'text/plain'])
    await say('type', compileStreaming(of(EMPTY, { 'Content-Type': type })));
  await say('no type', compileStreaming(new Response(EMPTY)));
  await say('status', compileStreaming(of(EMPTY, WASM, 404)));
  await say('error', compileStreaming(Response.error()));
  const used = of(EMPTY);
  await used.arrayBuffer();
  await say('used', compileStreaming(used));
  const locked = of(EMPTY);
  locked.body.getReader();
  await say('locked', compileStreaming(locked));
  for (const body of ['no module', '', null]) {
    await say('bytes', compileStreaming(of(body)));
    await say('bytes', instantiateStreaming(of(body)));
  }

  await say('parts', compileStreaming(streamOf({ start(c) {
    c.enqueue(new DataView(EMPTY.buffer.slice(0), 0, 3));
    c.enqueue(EMPTY.buffer.slice(3, 5));
    c.enqueue(EMPTY.subarray(5));
    c.close();
  } })));
  const shared = new Uint8Array(4);
  let part = 0;
  await say('reused chunk', compileStreaming(streamOf({ pull(c) {
    if (part === 2) return c.close();
    shared.set(EMPTY.subarray(part * 4, part * 4 + 4));
    part += 1;
    c.enqueue(shared);
  } }, )));
  await say('text chunk', compileStreaming(streamOf({ start(c) { c.enqueue('text'); c.close(); } })));
  await say('failing body', compileStreaming(streamOf({ start(c) { c.error(new Error('mine')); } })));
  await say('failing later', instantiateStreaming(streamOf({ pull(c) {
    c.enqueue(EMPTY.slice(0, 4));
    c.error(new Error('mine later'));
  } })));

  // The options are read inside the call, in V8's order.
  const log = [];
  const named = (list) => new Proxy(list, { get(o, key) { log.push('get ' + String(key)); return o[key]; }, has(o, key) { log.push('has ' + String(key)); return key in o; } });
  const options = () => ({ get builtins() { log.push('builtins'); return named(['js-string']); }, get importedStringConstants() { log.push('constants'); return 's'; } });
  for (const call of [(o) => compileStreaming(of(EMPTY), o), (o) => instantiateStreaming(of(EMPTY), {}, o)]) {
    const done = call(options());
    console.log('options', log.splice(0).join());
    await say('options', done);
    console.log('options', log.length);
    for (const odd of [null, 1, 'x', { builtins: null }, { builtins: 'js-string' }, { builtins: ['nope'] }, { importedStringConstants: 5 }])
      await say('options', call(odd));
  }
  // Imports and exports the global s.x.
  const STRING = Buffer.from('0061736d0100000002080101730178036f0007050101780300', 'hex');
  const changed = { importedStringConstants: 's' };
  const early = instantiateStreaming(of(STRING), { s: { x: 'guest' } }, changed);
  changed.importedStringConstants = 'different';
  console.log('constant', (await early).instance.exports.x.value);
  const unread = of(EMPTY);
  for (const source of [unread, new Promise(() => {})])
    await say('throwing options', compileStreaming(source, { get builtins() { throw new Error('options'); } }));
  console.log(unread.bodyUsed);
  const gone = new Uint8Array(4);
  structuredClone(gone, { transfer: [gone.buffer] });
  await say('detached chunk', compileStreaming(streamOf({ start(c) { c.enqueue(gone); c.enqueue(gone.buffer); c.enqueue(EMPTY); c.close(); } })));

  const response = of(EMPTY);
  const pending = compileStreaming(response);
  console.log(pending instanceof Promise, pending.constructor === Promise, response.bodyUsed);
  await pending;
  console.log(response.bodyUsed);
  const { compile, instantiate } = WebAssembly;
  WebAssembly.compile = WebAssembly.instantiate = () => { console.log('called'); };
  await say('replaced', instantiateStreaming(of(EMPTY)));
  Object.assign(WebAssembly, { compile, instantiate });
  for (const name of ['compileStreaming', 'instantiateStreaming']) {
    const { value, ...how } = Object.getOwnPropertyDescriptor(WebAssembly, name);
    console.log(value.name, value.length, JSON.stringify(how));
    console.log('text', String(value));
    try { new value(of(EMPTY)); } catch (error) { console.log(error.name); }
  }

  const server = http.createServer((request, answer) => {
    if (request.url === '/lost') return answer.writeHead(404, WASM).end();
    answer.writeHead(200, WASM);
    answer.write(IMPORTS.subarray(0, 10));
    setTimeout(() => answer.end(IMPORTS.subarray(10)), 5);
  }).listen(0, async () => {
    const at = 'http://localhost:' + server.address().port;
    await say('fetched', instantiateStreaming(fetch(at + '/m.wasm'), { m: { f() {} } }));
    await say('not found', compileStreaming(fetch(at + '/lost')));
    server.close();
    // Nothing else holds the process.
    say('last', compileStreaming(of(EMPTY)));
  });
})();
`;
