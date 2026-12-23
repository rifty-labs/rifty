/** Bodies of a loopback `fetch` arrive as they are written, wait for their reader, and hold no process. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  nodeFetch: true,
  code: `
    const http = require('node:http');
    const turns = [];
    const turn = () => new Promise((resolve) => turns.push(resolve));
    let produced = 0;
    const server = http.createServer(async (req, res) => {
      if (req.url === '/sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (let i = 0; i < 3; i++) {
          res.write('data: ' + i + '\\n\\n');
          await turn();
        }
        res.end('data: [DONE]\\n\\n');
      } else if (req.url === '/duplex') {
        res.writeHead(200);
        res.flushHeaders();
        for await (const chunk of req) res.write(String(chunk).toUpperCase());
        res.end();
      } else if (req.url === '/endless') {
        const chunk = Buffer.alloc(1 << 20);
        res.on('close', () => { produced = 'closed'; });
        const more = () => {
          while (typeof produced === 'number') {
            produced += 1;
            if (!res.write(chunk)) return;
          }
        };
        res.on('drain', more);
        more();
      } else if (req.url === '/early') {
        res.end('enough');
      } else {
        res.end('small');
      }
    });
    server.listen(0, async () => {
      const base = 'http://localhost:' + server.address().port;
      const text = new TextDecoder();
      const events = (await fetch(base + '/sse')).body.getReader();
      for (;;) {
        // The server writes the next event only now: a buffered answer would never come.
        const { done, value } = await events.read();
        if (done) break;
        console.log('event', JSON.stringify(text.decode(value)));
        turns.shift()?.();
      }
      let upload;
      const body = new ReadableStream({ start: (controller) => { upload = controller; } });
      upload.enqueue(Buffer.from('a'));
      const duplex = (await fetch(base + '/duplex', { method: 'POST', body, duplex: 'half' })).body.getReader();
      console.log('duplex', text.decode((await duplex.read()).value));
      upload.enqueue(Buffer.from('b'));
      console.log('duplex', text.decode((await duplex.read()).value));
      upload.close();
      console.log('duplex', (await duplex.read()).done);

      const lines = [];
      for await (const chunk of (await fetch(base + '/early', { method: 'POST', body: 'x'.repeat(1 << 22) })).body) lines.push(text.decode(chunk));
      console.log('answered before the upload is read', lines.join(''));

      const endless = await fetch(base + '/endless');
      const reader = endless.body.getReader();
      await reader.read();
      for (let i = 0; i < 20; i++) await (await fetch(base + '/small')).text();
      console.log('producer waits for its reader', produced < 64);
      await reader.cancel();
      while (produced !== 'closed') await new Promise((resolve) => setTimeout(resolve, 5));
      console.log('cancel closes the connection', produced);
      // An unread answer holds neither the server's close nor the process.
      const unread = await fetch(base + '/small');
      server.close(() => console.log('server closed', unread.bodyUsed));
    });
  `,
};

export default c;
