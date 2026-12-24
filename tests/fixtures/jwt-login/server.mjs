// A backend's sign-in: a password check, tokens by jsonwebtoken (HS256, RS256, ES256) and jose, a
// guarded route, a webhook signature. It calls itself and prints what a client sees; every line that
// is not random is the same in Node.
import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  createSecretKey,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import express from 'express';
import { SignJWT, jwtVerify } from 'jose';
import jwt from 'jsonwebtoken';

const rsa = createPrivateKey(readFileSync('rsa_private_2048.pem'));
const ec = createPrivateKey(readFileSync('ec_p256_private.pem'));
const keys = {
  HS256: ['server secret', 'server secret'],
  RS256: [rsa, createPublicKey(rsa)],
  ES256: [ec, createPublicKey(ec)],
};
const pepper = createSecretKey(Buffer.from('pepper'));
const digest = (text) => createHmac('sha256', pepper).update(text).digest();
const users = new Map([['ada', digest('correct horse')]]);

const app = express();
app.use(express.json({ verify: (req, _res, raw) => Object.assign(req, { raw }) }));
// The Workbench opens a listening port in its preview.
app.get('/', (_req, res) => res.send('sign-in'));
app.post('/login/:alg', (req, res) => {
  const { user, password } = req.body;
  const known = users.get(user);
  if (!known || !timingSafeEqual(known, digest(password))) return res.sendStatus(401);
  const [key] = keys[req.params.alg];
  res.json({ token: jwt.sign({ sub: user, iat: 1700000000 }, key, { algorithm: req.params.alg }) });
});
app.get('/me/:alg', (req, res) => {
  try {
    const token = req.headers.authorization?.slice('Bearer '.length);
    res.json(jwt.verify(token, keys[req.params.alg][1], { algorithms: [req.params.alg] }));
  } catch (error) {
    res.status(401).json({ error: `${error.name}: ${error.message}` });
  }
});
app.post('/jose', async (_req, res) => {
  const token = await new SignJWT({ via: 'jose' }).setProtectedHeader({ alg: 'ES256' }).sign(ec);
  const { payload } = await jwtVerify(token, createPublicKey(ec));
  res.json({ jose: payload, jsonwebtoken: jwt.verify(token, createPublicKey(ec)) });
});
app.post('/webhook', (req, res) => {
  const signature = Buffer.from(req.headers['x-signature'] ?? '', 'hex');
  const expected = createHmac('sha256', 'whsec').update(req.raw).digest();
  const valid = signature.length === expected.length && timingSafeEqual(signature, expected);
  res.sendStatus(valid ? 204 : 400);
});

const server = app.listen(4382, '127.0.0.1', async () => {
  const call = (method, path, headers = {}, body = undefined) =>
    new Promise((resolve, reject) => {
      const all = { 'content-type': 'application/json', ...headers };
      const sent = request(`http://127.0.0.1:4382${path}`, { method, headers: all }, (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode, text }));
      });
      sent.on('error', reject).end(body);
    });
  const credentials = JSON.stringify({ user: 'ada', password: 'correct horse' });
  for (const alg of Object.keys(keys)) {
    const { status, text } = await call('POST', `/login/${alg}`, {}, credentials);
    const { token } = JSON.parse(text);
    console.log(alg, status, alg === 'ES256' ? token.length : token);
    const me = await call('GET', `/me/${alg}`, { authorization: `Bearer ${token}` });
    console.log(alg, 'me', me.status, me.text);
    const forged = await call('GET', `/me/${alg}`, {
      authorization: `Bearer ${token.slice(0, -4)}AAAA`,
    });
    console.log(alg, 'forged', forged.status, forged.text);
  }
  const wrong = await call(
    'POST',
    '/login/RS256',
    {},
    JSON.stringify({ user: 'ada', password: 'x' }),
  );
  console.log('wrong password', wrong.status);
  console.log('no token', (await call('GET', '/me/RS256')).text);
  console.log('jose', (await call('POST', '/jose')).text);
  const event = '{"event":"paid"}';
  const signature = createHmac('sha256', 'whsec').update(event).digest('hex');
  console.log(
    'webhook',
    (await call('POST', '/webhook', { 'x-signature': signature }, event)).status,
  );
  console.log('webhook, unsigned', (await call('POST', '/webhook', {}, event)).status);
  server.close();
});
