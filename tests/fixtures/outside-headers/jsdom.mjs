// A page's script from outside is asked for with a `Referer`.
import { JSDOM } from 'jsdom';

const [target] = process.argv.slice(2);

const page = `<script src="${target}/script.js"></script>`;
const { window } = new JSDOM(page, {
  url: 'http://localhost:3000/',
  resources: 'usable',
  runScripts: 'dangerously',
});
await new Promise((resolve) => window.addEventListener('load', resolve));
console.log('jsdom', window.loaded);

process.exit();
