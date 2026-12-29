// Vite's HTTPS dev server in another process, asked for the page by a program.
import { spawn } from 'node:child_process';
import https from 'node:https';
import { stripVTControlCharacters } from 'node:util';

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
let said = '';
for await (const part of vite.stdout.setEncoding('utf8')) {
  said += stripVTControlCharacters(part);
  if (/https:\/\/localhost:\d+\//.test(said)) break;
}
console.log(/https:\/\/localhost:\d+\//.exec(said)?.[0]);
https.get({ port: 5199, path: '/', rejectUnauthorized: false }, async (res) => {
  const { encrypted } = res.socket;
  let text = '';
  for await (const part of res) text += part;
  console.log(res.statusCode, String(encrypted), String(/@vite\/client/.test(text)));
  vite.kill('SIGKILL');
  process.exit();
});
