// The clients people use, each to a server of the same project. `own`: of the same process.
import { once } from 'node:events';
import { Redis } from 'ioredis';
import mysql from 'mysql2/promise';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { createClient } from 'redis';
import { serve } from './server.mjs';

const own = process.argv[2] === 'own';
const host = '127.0.0.1';
const programs = {
  async postgres(port) {
    const options = { port, user: 'me', password: 'secret', database: 'd' };
    const client = new pg.Client({ host, ...options });
    await client.connect();
    console.log((await client.query('select 1')).rows[0].q);
    await client.end();
    const pool = new pg.Pool({ host: 'localhost', ...options, max: 2 });
    const long = 'x'.repeat(300_000);
    const answers = await Promise.all(['a', long, 'c', 'd'].map((text) => pool.query(text)));
    console.log(answers.map(({ rows: [{ q }] }) => (q === long ? 'long' : q)).join());
    await pool.end();
  },
  async redis(port) {
    const client = createClient({ url: `redis://localhost:${port}`, RESP: 2 });
    await client.connect();
    const counts = await Promise.all(Array.from({ length: 300 }, () => client.incr('n')));
    console.log(await client.set('a', '1'), await client.get('a'), counts.at(-1));
    await client.close();
    const other = new Redis({ port, host });
    const heard = other.duplicate();
    await heard.subscribe('news');
    const message = once(heard, 'message');
    await other.publish('news', 'hi');
    console.log(await other.get('a'), String(await other.get('none')), (await message).join());
    console.log(await other.quit(), await heard.quit());
  },
  async mail(port) {
    const from = 'a@own.test';
    const to = ['b@own.test', 'c@own.test'];
    const options = { host: 'localhost', port, ignoreTLS: true };
    const auth = { user: 'me', pass: 'secret' };
    const one = nodemailer.createTransport({ ...options, auth });
    console.log(await one.verify());
    console.log((await one.sendMail({ from, to, text: 'x'.repeat(400_000) })).response);
    const pool = nodemailer.createTransport({ ...options, pool: true, maxConnections: 2 });
    const sent = await Promise.all([1, 2, 3].map((n) => pool.sendMail({ from, to, text: `${n}` })));
    console.log(sent.map(({ accepted, response }) => `${accepted.length} ${response}`).join());
    pool.close();
    const url = nodemailer.createTransport(`smtp://me:secret@localhost:${port}?ignoreTLS=true`);
    console.log((await url.sendMail({ from, to, text: 'url' })).response);
  },
  async mysql(port) {
    const client = await mysql.createConnection({ host, port, user: 'me' });
    console.log((await client.query('select 2'))[0][0].q);
    client.destroy();
  },
};
for (const [kind, run] of Object.entries(programs)) {
  const server = await serve(kind, own);
  console.log(kind);
  await run(server.port);
  await server.stop();
}
console.log('done');
