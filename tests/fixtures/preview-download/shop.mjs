// An admin's table of orders: Express, helmet and FileSaver, each as its README has it.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import express from 'express';
import helmet from 'helmet';

const require = createRequire(import.meta.url);
const orders = [
  [1, 'Zoë, "the first"', 120],
  [2, 'Фёдор', 80],
];
const csv = `id,client,total\n${orders
  .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join())
  .join('\n')}\n`;
writeFileSync(new URL('./report.csv', import.meta.url), csv);

const app = express();
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: { scriptSrc: ["'self'", "'unsafe-inline'"], frameSrc: ["'none'"] },
    },
  }),
);
app.get('/', (_req, res) => {
  res.send(`<!doctype html><title>orders</title>
<table>${orders.map((row) => `<tr><td>${row.join('<td>')}`).join('')}</table>
<a id="report" href="/report" download>Report</a>
<a id="export" href="/orders/export?format=csv" download>Export</a>
<button id="saved">Save</button><button id="blob">Save the page's own</button>
<script src="/FileSaver.js"></script>
<script>
saved.onclick = () => saveAs('/orders/export?format=csv', 'my orders.csv');
blob.onclick = () => saveAs(new Blob([document.querySelector('table').innerText]), 'table.txt');
</script>`);
});
app.get('/FileSaver.js', (_req, res) => {
  res.type('js').send(readFileSync(require.resolve('file-saver'), 'utf8'));
});
app.get('/report', (_req, res) => {
  res.download(new URL('./report.csv', import.meta.url).pathname, 'report ё.csv');
});
app.get('/orders/export', (_req, res) => {
  res.type('csv').send(csv);
});
app.listen(Number(process.argv[2]), () => console.log('up'));
