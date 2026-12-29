// Pages that look for `navigator.serviceWorker`, and use it as their tools do.
import { createServer } from 'node:http';

const look = `const look = (win) => ('serviceWorker' in win.navigator) + ' ' + typeof win.navigator.serviceWorker;`;
const page = (title, script = '') => `<!doctype html><html><head><title>${title}</title>
<script>${look} window.atStart = look(window);</script></head>
<body><h1>${title}</h1><pre></pre><script>${script}</script></body></html>`;
const say = `const say = (text) => { document.querySelector('pre').textContent = text; };`;
const pages = {
  // Create React App's `serviceWorkerRegistration.unregister()`.
  '/unregister': `${say} if ('serviceWorker' in navigator)
    navigator.serviceWorker.ready.then((r) => r.unregister()).then((done) => say('unregistered ' + done));
  else say('no service workers');`,
  '/register': `${say} if ('serviceWorker' in navigator)
    navigator.serviceWorker.register('/sw.js').then((r) => say('registered ' + r.scope), (e) => say(e.message));
  else say('no service workers');`,
};
/** What answers `/held`, once that is asked for. */
const held = Promise.withResolvers();
const answer = async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const send = (type, text, headers) =>
    response.writeHead(200, { 'content-type': type, ...headers }).end(text);
  if (pathname === '/sw.js') return send('text/javascript', "addEventListener('fetch', () => {});");
  if (pathname.startsWith('/api/')) return send('text/plain', `program ${pathname}`);
  if (pathname === '/blocked')
    return send('text/html', page(pathname), { 'content-security-policy': "script-src 'none'" });
  if (pathname === '/held') return held.resolve(() => send('text/html', page(pathname)));
  if (pathname === '/arrived') await held.promise;
  if (pathname === '/release') (await held.promise)();
  send('text/html', page(pathname, pages[pathname]));
};
createServer(answer).listen(Number(process.argv[2]), () => console.log('up'));
