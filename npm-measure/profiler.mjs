/** CPU samples of every worker, in slices: a worker that ends takes only its last slice along. */
import { createRequire } from 'node:module';
const WebSocket = createRequire(`${process.env.W}/package.json`)('ws');
export async function profiler(port) {
  const { webSocketDebuggerUrl } = await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json();
  const ws = new WebSocket(webSocketDebuggerUrl, { maxPayload: 1 << 30 });
  await new Promise((r) => ws.once('open', r));
  let id = 0;
  const waits = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((r) => {
      waits.set(++id, r);
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
  const sessions = new Map();
  const gone = new Set();
  ws.on('message', async (raw) => {
    const m = JSON.parse(String(raw));
    if (m.id) {
      waits.get(m.id)?.(m.result ?? m);
      waits.delete(m.id);
      return;
    }
    if (m.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = m.params;
      void send('Target.setAutoAttach', attach, sessionId);
      if (targetInfo.type !== 'worker') return;
      sessions.set(sessionId, { url: targetInfo.url, slices: [] });
      await send('Profiler.enable', {}, sessionId);
      await send('Profiler.setSamplingInterval', { interval: 1000 }, sessionId);
      await send('Profiler.start', {}, sessionId);
    }
    if (m.method === 'Target.detachedFromTarget') gone.add(m.params.sessionId);
  });
  await send('Target.setAutoAttach', attach);
  const slice = () =>
    Promise.race([
      Promise.all(
        [...sessions]
          .filter(([s]) => !gone.has(s))
          .map(async ([s, rec]) => {
            const r = await send('Profiler.stop', {}, s);
            void send('Profiler.start', {}, s);
            if (r?.profile) rec.slices.push(r.profile);
          }),
      ),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  const timer = setInterval(slice, 3000);
  return async () => {
    clearInterval(timer);
    await slice();
    ws.close();
    return [...sessions.values()];
  };
}
