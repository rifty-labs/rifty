// How services test themselves: fastify's inject (a response object of its own on
// `http.ServerResponse`, no port) and supertest over an app that never listens.
import express from 'express';
import fastify from 'fastify';
import supertest from 'supertest';

const app = fastify();
app.post('/users', async (request, reply) => {
  reply.code(201).header('x-user', request.body.name);
  return { made: request.body.name, host: request.headers.host };
});
app.get('/stream', (request, reply) => {
  reply.raw.writeHead(200, { 'content-type': 'text/plain' });
  reply.raw.write('one ');
  setTimeout(() => reply.raw.end('two'), 5);
  reply.hijack();
});
const made = await app.inject({ method: 'POST', url: '/users', payload: { name: 'ann' } });
console.log(`fastify ${made.statusCode} ${made.headers['x-user']} ${made.body}`);
const { statusCode, headers, payload } = await app.inject('/stream');
console.log(
  `fastify ${statusCode} ${headers['transfer-encoding']} ${headers.connection} ${payload}`,
);
console.log(`fastify ${(await app.inject().get('/none').end()).statusCode}`);
await app.close();

const web = express().use(express.json());
web.post('/echo', (req, res) => res.status(202).json({ got: req.body }));
const echoed = await supertest(web)
  .post('/echo')
  .send({ n: 1 })
  .expect(202)
  .expect('content-type', /json/);
console.log(`supertest ${echoed.status} ${echoed.text}`);
