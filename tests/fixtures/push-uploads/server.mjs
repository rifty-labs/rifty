// A backend that takes an upload and tells a browser about it: checksums by piping into hashes, an
// integrity string from ssri, a cache key from object-hash, a Web Push message encrypted by web-push
// (ECDH, HKDF, AES-GCM; ES256 for the server's own key) and opened as the browser does, a data key
// sealed for another service by RSA-OAEP. Every line is the same in Node.
import {
  constants,
  createDecipheriv,
  createECDH,
  createHash,
  createHmac,
  generateKeyPairSync,
  getHashes,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';
import { createReadStream, createWriteStream, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream/promises';
import ece from 'http_ece';
import objectHash from 'object-hash';
import ssri from 'ssri';
import * as webpush from 'web-push';

const file = 'upload.txt';
writeFileSync(file, 'a line of the upload\n'.repeat(20_000));
const checksum = createHash('sha256');
await pipeline(createReadStream(file), checksum);
console.log('sha256', checksum.digest('hex'));
await new Promise((done) =>
  createReadStream(file)
    .pipe(createHash('ripemd160').setEncoding('hex'))
    .on('data', (digest) => console.log('ripemd160', digest))
    .on('end', done),
);
console.log('ssri', String(await ssri.fromStream(createReadStream(file))));
console.log('object-hash', objectHash({ user: 'ada', tags: ['a', 'b'] }), getHashes().length);

const browser = createECDH('prime256v1');
browser.generateKeys();
const auth = randomBytes(16);
const { publicKey, privateKey } = webpush.generateVAPIDKeys();
webpush.setVapidDetails('mailto:ops@example.com', publicKey, privateKey);
const service = generateKeyPairSync('rsa', { modulusLength: 2048 });

const server = createServer(async (req, res) => {
  if (req.url === '/upload') {
    const signature = createHmac('sha256', 'webhook secret');
    await pipeline(
      req,
      async function* (body) {
        for await (const chunk of body) {
          signature.write(chunk);
          yield chunk;
        }
      },
      createWriteStream('received.txt'),
    );
    signature.end();
    const [digest] = await signature.toArray();
    res.end(digest.toString('hex') === req.headers['x-signature'] ? 'accepted' : 'refused');
  } else if (req.url === '/push') {
    const sealed = Buffer.concat(await req.toArray());
    const options = {
      version: 'aes128gcm',
      privateKey: browser,
      authSecret: auth.toString('base64url'),
    };
    res.end(`${req.headers['content-encoding']} ${ece.decrypt(sealed, options)}`);
  } else res.end('uploads');
});

server.listen(4384, '127.0.0.1', async () => {
  const send = (path, headers, body) =>
    new Promise((resolve, reject) => {
      const options = { method: 'POST', headers };
      const sent = request(`http://127.0.0.1:4384${path}`, options, async (response) =>
        resolve(Buffer.concat(await response.toArray()).toString()),
      );
      sent.on('error', reject).end(body);
    });
  const body = Buffer.from('a line of the upload\n'.repeat(5_000));
  const signature = createHmac('sha256', 'webhook secret').update(body).digest('hex');
  console.log('upload', await send('/upload', { 'x-signature': signature }, body));
  console.log('forged', await send('/upload', { 'x-signature': 'x' }, body));

  const subscription = {
    endpoint: 'https://push.example.com/send/1',
    keys: { p256dh: browser.getPublicKey('base64url'), auth: auth.toString('base64url') },
  };
  const message = webpush.generateRequestDetails(subscription, JSON.stringify({ file }));
  console.log('push', await send('/push', message.headers, message.body));
  try {
    webpush.generateRequestDetails(
      { ...subscription, keys: { ...subscription.keys, p256dh: 'AAAA' } },
      'x',
    );
  } catch (error) {
    console.log('bad subscription', error.message);
  }

  const dataKey = randomBytes(32);
  const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
  const wrapped = publicEncrypt({ key: service.publicKey, ...padding }, dataKey);
  const opened = privateDecrypt({ key: service.privateKey, ...padding }, wrapped);
  console.log('data key', wrapped.length, opened.equals(dataKey));
  try {
    createDecipheriv('aes-256-gcm', opened, randomBytes(12)).setAuthTag(randomBytes(16)).final();
  } catch (error) {
    console.log('no such message', error.message);
  }
  server.close();
});
