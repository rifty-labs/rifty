// How a parent Worker ends after its child, no rifty: which ends keep the parent (ADR-0548).
//   node docs/backlog/kernel/reference/nested-worker-notice-drop-repro/ends.mjs 40
// The page terminates the parent as it reports ready; `busy`: the parent's loop is held after that.
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';

const CHILD = `
const done = () => postMessage('done');
if (self.name) navigator.locks.request(self.name, () => { done(); return new Promise(() => {}); });
else done();
`;
const PARENT = `
const { end, id, busy } = JSON.parse(self.name);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
onmessage = () => {
  const child = new Worker('child.js', { name: end === 'lock' ? id : '' });
  child.onmessage = async () => {
    if (end !== 'release') child.terminate();
    if (end === 'turn') await sleep(0);
    if (end === 'wait20') await sleep(20);
    if (end === 'lock') await navigator.locks.request(id, () => {});
    postMessage('ready');
    for (const start = performance.now(); performance.now() - start < busy; );
  };
};
`;
const FILES = { '/': '<p>', '/parent.js': PARENT, '/child.js': CHILD };
const server = createServer((request, response) => {
  const path = (request.url ?? '').split('?')[0];
  response.writeHead(path in FILES ? 200 : 404, {
    'content-type': path === '/' ? 'text/html' : 'text/javascript',
  });
  response.end(FILES[path]);
}).listen(0);
const count = Number(process.argv[2] ?? 40);
const browser = await chromium.launch();
for (const busy of [0, 5]) {
  for (const end of ['terminate', 'turn', 'wait20', 'lock', 'release']) {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.evaluate(
      async ({ count, end, busy }) => {
        for (let round = 0; round < count; round += 1) {
          await new Promise((resolve) => {
            const name = JSON.stringify({ end, busy, id: `${end}-${busy}-${round}` });
            const parent = new Worker('parent.js', { name });
            parent.onmessage = () => {
              parent.terminate();
              resolve(undefined);
            };
            parent.postMessage('go');
          });
        }
      },
      { count, end, busy },
    );
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    const kept = page.workers().map((worker) => worker.url().split('/').pop());
    console.log(`busy ${busy} ${end}: kept ${kept.length}/${count} ${[...new Set(kept)]}`);
    await page.close();
  }
}
await browser.close();
server.close();
