// npm ws 8: send, close(), wait for 'close'; the server first reads D ms after the handshake. Four connections of one program.
const WebSocket = require('ws');
const t0 = Date.now();
const say = (l) => console.log(`C|${l}`);
for (const [kib, ms] of [
  [1024, 5000],
  [16384, 5000],
  [1024, 35000],
  [16384, 35000],
]) {
  const name = `${kib}K d${ms}`;
  const ws = new WebSocket(`ws://${process.env.TO}/d${ms}/${kib}`);
  ws.on('error', (e) => say(`${name} error ${e.message}`));
  ws.on('close', (code) =>
    say(`${name} close ${code} after ${Math.round((Date.now() - t0) / 1000)} s`),
  );
  ws.on('open', () => {
    ws.send(Buffer.alloc(kib * 1024));
    ws.close(1000);
  });
}
