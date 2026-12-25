import Fastify from 'fastify';
import { get } from './get.mjs';

const app = Fastify({ keepAliveTimeout: 1000, requestTimeout: 5000 });
const schema = {
  body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
};
app.get('/hello/:who', async (req) => ({ hello: req.params.who, ip: req.ip }));
app.post('/users', { schema }, async (req, reply) => reply.code(201).send(req.body));
await app.listen({ port: 4391, host: '127.0.0.1' });
console.log(await get(4391, '/hello/bob'));
console.log(await get(4391, '/users', { name: 'a' }));
console.log(await get(4391, '/users', { nam: 1 }));
console.log(await get(4391, '/none'));
await app.close();
console.log(`closed ${!app.server.listening}`);
