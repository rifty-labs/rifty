// What clients set by themselves, on their way to a host outside.
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import axios from 'axios';
import { wrapper } from 'axios-cookiejar-support';
import { CookieJar } from 'tough-cookie';
import { request, fetch as undiciFetch } from 'undici';
import WebSocket from 'ws';

const [target] = process.argv.slice(2);

console.log('axios', (await axios.post(`${target}/x`, 'body')).data);

const jar = new CookieJar();
await jar.setCookie('sid=1', target);
console.log(
  'axios with a cookie jar',
  (await wrapper(axios.create({ jar })).get(`${target}/x`)).data,
);

const answer = await undiciFetch(`${target}/x`, { method: 'POST', body: 'body' });
console.log('undici.fetch', await answer.text());

// A virtual host cannot be chosen: the URL's answers.
const virtual = await request(`${target}/x`, { headers: { host: 'other.example' } });
console.log('undici, another host', await virtual.body.text());

const ws = new WebSocket(target.replace('http', 'ws'), {
  headers: { Authorization: 'Bearer key' },
});
await new Promise((resolve, reject) => ws.on('open', resolve).on('error', reject));
console.log('ws open');
ws.terminate();

const s3 = new S3Client({
  endpoint: target,
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: 'id', secretAccessKey: 'secret' },
  maxAttempts: 1,
});
const put = new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: Buffer.alloc(3_000_000) });
console.log(`S3 PUT ${(await s3.send(put)).$metadata.httpStatusCode}`);

process.exit();
