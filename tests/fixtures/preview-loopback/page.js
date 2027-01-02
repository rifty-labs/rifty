// What a page of port A asks of its program's port B by `http://localhost:B`, and of others (C72). The query names
// the ports: `a` (its own), `b`, `n` (nobody), `q` (a server of the machine), `c` (the program's, closed); `preview`: the
// preview's own address of B is asked too. `result`: each row, and what each server was told.
(async () => {
  const query = new URLSearchParams(location.search);
  const [A, B, N, Q, C] = ['a', 'b', 'n', 'q', 'c'].map((name) => query.get(name));
  const b = `http://localhost:${B}`;
  const names = (text) =>
    String(text)
      .replaceAll(`:${A}`, ':A')
      .replaceAll(`:${B}`, ':B')
      .replaceAll(`:${N}`, ':N')
      .replaceAll(`:${Q}`, ':Q')
      .replaceAll(`:${C}`, ':C');
  const rows = {};
  const cap = (promise) =>
    Promise.race([promise, new Promise((done) => setTimeout(done, 8000, 'timeout'))]);
  const row = async (k, ask) => {
    rows[k] = names(await cap(ask().catch((e) => `threw ${e.name}`)));
  };
  const text = async (r) => `${r.status} ${await r.text()}`;
  const asked = (url, init) => fetch(url, init).then(text, (e) => e.name);
  const at = (path, k) => `${b}${path}?k=${k}`;

  await row('fetch', () => asked(at('/api', 'fetch')));
  await row('include', () => asked(at('/api', 'include'), { credentials: 'include' }));
  await row(
    'xhr',
    () =>
      new Promise((done) => {
        const xhr = new XMLHttpRequest();
        xhr.onload = () => done(`${xhr.status} ${xhr.responseText}`);
        xhr.onerror = () => done('error');
        xhr.open('POST', at('/api', 'xhr'));
        xhr.send('x');
      }),
  );
  const element = (name, attributes) =>
    new Promise((done) => {
      const node = Object.assign(document.createElement(name), attributes);
      node.onload = () => done('load');
      node.onerror = () => done('error');
      document.head.append(node);
    });
  await row('img', () => element('img', { src: at('/img', 'img') }));
  await row(
    'script',
    async () => `${await element('script', { src: at('/js', 'script') })} ${self.ran}`,
  );
  await row('css', () => element('link', { rel: 'stylesheet', href: at('/css', 'css') }));
  // Its `Referer` is the style sheet's.
  await row('css-imports', () =>
    element('link', { rel: 'stylesheet', href: at('/css-imports', 'css-imports') }),
  );
  await row('module', () => element('script', { type: 'module', src: at('/mod', 'module') }));
  await row('import', async () => (await import(at('/mod', 'import'))).default);
  let events;
  await row('event-source', () =>
    new Promise((done) => {
      events = new EventSource(at('/events', 'event-source'));
      events.onmessage = ({ data }) => done(`message ${data}`);
      events.onerror = () => done('error');
    }).finally(() => events.close()),
  );
  await row('beacon', async () => navigator.sendBeacon(at('/api', 'beacon'), 'x'));
  const work = (worker, k) =>
    new Promise((done) => {
      worker.onmessage = ({ data }) => done(data);
      worker.onerror = () => done('error');
      worker.postMessage([b, k]);
    });
  await row('worker', () => work(new Worker('/worker.js'), 'worker'));
  const source = await (await fetch('/worker.js')).text();
  await row('blob-worker', () =>
    work(
      new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))),
      'blob-worker',
    ),
  );
  await row('redirect', async () => {
    const r = await fetch(
      `${at('/r', 'redirect')}&to=${encodeURIComponent(at('/api', 'redirect-2'))}`,
    );
    return `${await text(r)} ${r.url}`;
  });
  await row('ip', () => asked(`http://127.0.0.1:${B}/api?k=ip`, { credentials: 'include' }));
  await row('ip-set', () =>
    asked(`http://127.0.0.1:${B}/set?k=ip-set`, { credentials: 'include' }),
  );
  await row('ip-again', () =>
    asked(`http://127.0.0.1:${B}/api?k=ip-again`, { credentials: 'include' }),
  );
  // Not the program's: as before.
  await row('nobody', () => asked(`http://localhost:${N}/api?k=nobody`));
  await row('machine', () => asked(`http://localhost:${Q}/api?k=machine`));
  // No CORS asked, no CORP told: a page with COEP has it from the browser, not from a service worker without.
  await row('machine-script', () =>
    element('script', { src: `http://localhost:${Q}/js?k=machine-script` }),
  );
  await row('closed', () => asked(`http://localhost:${C}/api?k=closed`));
  await row('sub-localhost', () => asked(`http://foo.localhost:${B}/api?k=sub-localhost`));
  await row('own', () => asked('/api?k=own'));
  await row('own-origin', () =>
    asked(`http://localhost:${A}/api?k=own-origin`, { referrerPolicy: 'strict-origin' }),
  );
  // Not told by `k`: Chromium asks again over a connection it had.
  await row('drop', () => asked(`${b}/drop`));
  if (query.has('preview'))
    await row('preview', () => asked(`${location.origin}/preview/${B}/api?k=preview`));
  // Declared: no CORS here (compat "Whose request a server of the preview is told").
  await row('no-cors-headers', () => asked(at('/n', 'no-cors-headers')));
  await row('preflight', () =>
    asked(at('/api', 'preflight'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
  );
  await row('exposed', async () => (await fetch(at('/api', 'exposed'))).headers.get('x-custom'));
  await row('type', async () => (await fetch(at('/api', 'type'))).type);
  await row('redirect-back', () =>
    asked(
      `${at('/r', 'redirect-back')}&to=${encodeURIComponent(`http://localhost:${A}/api?k=redirect-back-2`)}`,
    ),
  );
  for (const [i, [, host]] of globalThis.hosts.entries())
    await row(`spelling ${host}`, () => asked(`http://${host}:${B}/api?k=s${i}`));
  await new Promise((done) => setTimeout(done, 500));
  globalThis.result = { rows, seen: JSON.parse(await (await fetch('/seen')).text()) };
})();
