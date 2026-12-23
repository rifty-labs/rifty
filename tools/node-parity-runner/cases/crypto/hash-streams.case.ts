import type { ParityCase } from '../../src/types.ts';

/**
 * `Hash` and `Hmac` as Node's lazy `Transform`s, every OpenSSL name, and the options of `createHash`,
 * `createHmac` and `crypto.hash`: what a program reads from a stream, from `digest()` after it, and
 * the errors for wrong names, lengths and encodings. Oracle: live Node.
 */
const c: ParityCase = {
  setup: { files: { 'data.txt': 'some text\n'.repeat(20_000) } },
  code: `
    const crypto = require('node:crypto');
    const fs = require('node:fs');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { Transform, Readable, pipeline } = require('node:stream');
    const { pipeline: piped } = require('node:stream/promises');
    const { createHash, createHmac, hash } = crypto;
    const show = (v) => Buffer.isBuffer(v) ? 'Buffer ' + v.toString('hex') : JSON.stringify(v);
    const attempt = (label, run) => { try { console.log(label, show(run())); } catch (e) { console.log(label, 'throws', e.name, e.constructor.name, e.code, e.message, Object.keys(e).join()); } };
    for (const name of [...crypto.getHashes(), 'SHA-256', 'sha2-256', '2.16.840.1.101.3.4.2.1', 'nope', '', 'sha999']) {
      attempt('hash ' + name, () => createHash(name).update('abc').digest('hex'));
      attempt('hmac ' + name, () => createHmac(name, 'key').update('abc').digest('hex'));
      attempt('one shot ' + name, () => hash(name, 'abc'));
    }
    console.log(crypto.getHashes().join(), crypto.getHashes() !== crypto.getHashes());
    for (const [name, outputLength] of [['shake128', 5], ['shake256', 100], ['shake128', 0], ['sha256', 32], ['sha256', 31], ['sha256', 0], ['sha256', -1], ['sha256', '32'], ['sha3-256', 8]]) {
      attempt('outputLength ' + name + ' ' + outputLength, () => createHash(name, { outputLength }).update('abc').digest('hex'));
      attempt('one shot ' + name + ' ' + outputLength, () => hash(name, 'abc', { outputLength }));
    }
    attempt('copy with outputLength', () => createHash('shake128').update('a').copy({ outputLength: 40 }).digest('hex'));
    attempt('copy of sha256', () => createHash('sha256').update('a').copy({ outputLength: 5 }).digest('hex'));
    for (const options of ['hex', 'HEX', 'base64url', 'buffer', 'Buffer', '', 'nope', null, 5, {}, { outputEncoding: 'base64' }, { outputEncoding: 'buffer' }, { outputEncoding: 'x' }, []]) attempt('one shot ' + JSON.stringify(options), () => hash('sha256', 'abc', options));
    for (const args of [[], [5], ['sha256'], ['sha256', null], ['sha256', 5]]) attempt('one shot args ' + JSON.stringify(args), () => hash(...args));
    for (const encoding of ['hex', 'utf8', 'latin1', 'buffer', 'nope', 5]) attempt('hmac key ' + encoding, () => createHmac('sha256', '6b6579', { encoding }).update('abc').digest('hex'));
    attempt('hmac shared', () => createHmac('sha256', new Uint8Array(new SharedArrayBuffer(4)).buffer).update('abc').digest('hex'));

    const lazy = createHash('sha256');
    console.log(Object.keys(lazy).join(), lazy instanceof Transform, createHmac('sha1', 'k') instanceof Transform, Object.getPrototypeOf(createHash('md5')) === crypto.Hash.prototype, lazy.constructor.name, Object.keys(crypto.Hash.prototype).join(), Object.keys(crypto.Hmac.prototype).join());
    console.log(lazy.readableObjectMode, lazy.writable, lazy.writableHighWaterMark, createHash('md5', { highWaterMark: 5 }).writableHighWaterMark);
    (async () => {
      for (const make of [() => createHash('sha256'), () => createHash('sha512'), () => createHash('sha3-256'), () => createHmac('sha256', 'k'), () => createHmac('ripemd160', 'k')]) {
        const one = make();
        await piped(fs.createReadStream('data.txt'), one);
        console.log('piped', show(one.read()), show(one.read()));
        if (one instanceof crypto.Hash) attempt('digest after the end', () => one.digest('hex')); // an Hmac's is stale memory in Node
        attempt('digest again', () => one.digest('hex').length * (one instanceof crypto.Hash));
        const two = make();
        two.setEncoding('hex');
        two.write('some text', 'utf8'); two.write('6162', 'hex');
        two.end();
        for await (const chunk of two) console.log('iterated', chunk);
        attempt('update after the end', () => two.update('x') === two);
        const three = make();
        three.update('some ');
        three.end('text');
        console.log('update then end', show(Buffer.concat(await three.toArray())));
      }
      await new Promise((done) => pipeline(Readable.from(['a', 'b']), createHash('md5'), (error) => { console.log('callback', error); done(); }));
      const out = [];
      await piped(Readable.from([Buffer.from('a')]), createHash('sha1').setEncoding('hex'), async function* (source) { for await (const chunk of source) out.push(chunk); });
      console.log(out.join());
      for (const name of ['sha256', 'sha512', 'sha3-256']) {
        const ended = createHash(name);
        ended.end('abc');
        try { console.log(ended.copy().digest('hex')); } catch (e) { console.log('copy after the end', e.name, e.library, e.reason.endsWith('error')); } // which reason: OpenSSL's leftover queue
        attempt('update a copy after the end', () => ended.copy().update('x').digest('hex'));
        ended.read().fill(0);
        attempt('digest after a changed chunk', () => ended.digest('hex'));
        const taken = createHash(name).update('abc');
        taken.digest().fill(0);
        taken.end();
        console.log('chunk after a changed digest', show(taken.read()));
        for (const one of [createHash(name), createHmac(name, 'k')]) {
          attempt('digest(Symbol())', () => one.digest(Symbol('s')));
          attempt('update after it', () => one.update('abc').digest('hex'));
        }
        attempt('a third argument', () => new ended.constructor(name, {}, {}).update('abc').digest('hex'));
      }
      const bad = createHash('sha256').on('error', (e) => console.log('error', e.code, e.message));
      bad.write(5);
    })().catch((e) => console.log('rejected', e.code, e.message));
  `,
};

export default c;
