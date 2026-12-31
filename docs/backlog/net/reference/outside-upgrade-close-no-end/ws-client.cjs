// node ws-client.cjs ws://<host>:<port>/end — the same server through npm `ws` (8.23.0), which answers the Close itself.
const WebSocket = require('ws');
const log = (l) => console.log(`W|${l}`);
const ws = new WebSocket(process.argv[2]);
ws.on('open', () => log('open'));
ws.on('error', (e) => log(`error ${e.message}`));
ws.on('close', (code, reason) => log(`close ${code} ${reason}`));
