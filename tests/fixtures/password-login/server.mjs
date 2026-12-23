// A backend's accounts: scrypt password hashes behind passport-local, a cookie sealed by @hapi/iron, a
// session token encrypted as NextAuth 4 does (its own jose 4 and @panva/hkdf), a field kept in
// AES-256-GCM. It calls itself and prints what a client sees; every line is the same in Node.
import {
  createCipheriv,
  createDecipheriv,
  generateKeyPair,
  pbkdf2,
  randomBytes,
  scrypt,
  scryptSync,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import { request } from 'node:http';
import { promisify } from 'node:util';
import Iron from '@hapi/iron';
import hkdf from '@panva/hkdf';
import express from 'express';
import { EncryptJWT, jwtDecrypt } from 'jose';
import passport from 'passport';
import LocalStrategy from 'passport-local';

const SECRET = 'a password of at least 32 characters';
const hash = (password, salt = randomBytes(16)) => ({ salt, key: scryptSync(password, salt, 64) });
const users = new Map([['ada', hash('correct horse')]]);
console.log('scrypt', hash('correct horse', 'fixed salt').key.toString('hex'));
console.log(
  'pbkdf2',
  (await promisify(pbkdf2)('correct horse', 'fixed salt', 100_000, 32, 'sha256')).toString('hex'),
);

const dataKey = scryptSync(SECRET, 'data', 32);
function encrypt(text, iv = randomBytes(12)) {
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}
function decrypt(sealed) {
  const bytes = Buffer.from(sealed, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', dataKey, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return decipher.update(bytes.subarray(28), undefined, 'utf8') + decipher.final('utf8');
}
console.log('aes-256-gcm', encrypt('4111 1111 1111 1111', Buffer.alloc(12, 7)));

passport.use(
  new LocalStrategy((username, password, done) => {
    const user = users.get(username);
    if (!user) return done(null, false);
    scrypt(password, user.salt, 64, (error, key) => {
      if (error) return done(error);
      done(null, timingSafeEqual(key, user.key) && { name: username });
    });
  }),
);
const tokenKey = await hkdf('sha256', SECRET, '', 'NextAuth.js Generated Encryption Key', 32);

const app = express();
app.use(express.json(), passport.initialize());
// The Workbench opens a listening port in its preview.
app.get('/', (_req, res) => res.send('accounts'));
app.post('/login', passport.authenticate('local', { session: false }), async (req, res) => {
  const token = await new EncryptJWT({ sub: req.user.name })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(tokenKey);
  res.cookie('session', await Iron.seal({ user: req.user, token }, SECRET, Iron.defaults));
  res.json({ user: req.user, card: encrypt('4111') });
});
app.post('/me', async (req, res) => {
  try {
    const sealed = decodeURIComponent(req.headers.cookie.slice('session='.length));
    const { user, token } = await Iron.unseal(sealed, SECRET, Iron.defaults);
    const { payload } = await jwtDecrypt(token, tokenKey);
    res.json({ user, payload, card: decrypt(req.body.card) });
  } catch (error) {
    res.status(401).json({ error: `${error.name}: ${error.message}` });
  }
});

const server = app.listen(4383, '127.0.0.1', async () => {
  const post = (path, body, cookie = '') =>
    new Promise((resolve, reject) => {
      const headers = { 'content-type': 'application/json', cookie };
      const options = { method: 'POST', headers };
      const sent = request(`http://127.0.0.1:4383${path}`, options, async (response) => {
        let text = '';
        for await (const chunk of response) text += chunk;
        resolve({ status: response.statusCode, text, cookie: response.headers['set-cookie']?.[0] });
      });
      sent.on('error', reject).end(JSON.stringify(body));
    });
  const show = (label, { status, text }) => console.log(label, status, text);
  show('wrong password', await post('/login', { username: 'ada', password: 'x' }));
  show('unknown user', await post('/login', { username: 'bob', password: 'x' }));
  show('no password', await post('/login', { username: 'ada' }));
  const login = await post('/login', { username: 'ada', password: 'correct horse' });
  const [cookie] = login.cookie.split(';');
  const { user, card } = JSON.parse(login.text);
  console.log('login', login.status, user);
  show('me', await post('/me', { card }, cookie));
  show('me, cookie edited', await post('/me', { card }, `${cookie.slice(0, -4)}AAAA`));
  const edited = Buffer.from(card, 'base64url').fill(0, 12, 28).toString('base64url');
  show('me, card edited', await post('/me', { card: edited }, cookie));
  const { privateKey, publicKey } = await promisify(generateKeyPair)('ec', { namedCurve: 'P-256' });
  const data = Buffer.from('event');
  console.log('new key', verify('sha256', data, publicKey, sign('sha256', data, privateKey)));
  server.close();
});
