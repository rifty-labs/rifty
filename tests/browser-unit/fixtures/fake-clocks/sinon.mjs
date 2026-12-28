import http from 'node:http';
import sinon from 'sinon';
import request from 'supertest';
import { app, ask, listen } from './app.mjs';

// The clock is never moved and stays to the end: the program ends by itself. A fake `nextTick` stops
// Node's own `http`.
process.on('exit', (code) => console.log('exit', code));
const server = http.createServer(app);
const port = await listen(server);
const agent = new http.Agent({ keepAlive: true });
// Not `nextTick`: with it faked Node's own streams and `http` stop too.
const clock = sinon.useFakeTimers({ toNotFake: ['nextTick'] });
setTimeout(() => console.log('the clock moved'), 1);
console.log(await ask(port, '/get'));
console.log(await ask(port, '/kept', 'one', agent));
console.log(await ask(port, '/kept', 'two', agent));
const got = await request(app).get('/supertest').expect(200);
console.log(got.status, got.text ?? got.body.toString());
await request(server).post('/listening').send('text').expect(200);
agent.destroy();
await new Promise((closed) => server.close(closed));
console.log('closed', Date.now(), clock.countTimers());
