import type { ParityCase } from '../../src/types.ts';

/**
 * `createCipheriv`/`createDecipheriv`: bytes, tags and round trips of what programs encrypt with, by
 * call and as a stream; refused tags, keys and ivs; the errors' text and fields. Oracle: live Node.
 */
const c: ParityCase = {
  code: `
    const crypto = require('node:crypto');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { pipeline, Transform, Readable } = require('node:stream');
    const { createCipheriv, createDecipheriv, createSecretKey, getCipherInfo } = crypto;
    const show = (v) => Buffer.isBuffer(v) ? 'Buffer ' + v.toString('hex') : typeof v === 'string' ? JSON.stringify(v) : typeof v === 'object' ? JSON.stringify(v) : String(v);
    const fail = (e) => ['throws', e.name, e.constructor.name, e.code, e.message, e.library, e.reason, Object.keys(e).join(), JSON.stringify(e.opensslErrorStack)].join(' ');
    const attempt = (label, run) => {
      try { console.log(label, show(run())); } catch (e) { console.log(label, fail(e)); }
    };
    const bytes = (n, from = 1) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + from) & 255));
    const text = 'attack at dawn, ünïcode and more than two blocks of it';
    const box = (name, size, iv, options, aad) => {
      const cipher = createCipheriv(name, bytes(size), iv && bytes(iv), options);
      if (aad) cipher.setAAD(Buffer.from(aad), { plaintextLength: Buffer.byteLength(text) });
      const out = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      const tag = aad && cipher.getAuthTag();
      const open = createDecipheriv(name, bytes(size), iv && bytes(iv), options);
      if (aad) open.setAuthTag(tag).setAAD(Buffer.from(aad), { plaintextLength: out.length });
      const back = open.update(out, undefined, 'utf8') + open.final('utf8');
      return [name, out.toString('base64'), tag ? tag.toString('hex') : '-', back === text].join(' ');
    };
    // First: Node's call also empties OpenSSL's error queue, rifty's reads a list. Node's on x64 names
    // four more: TLS records by x86 instructions.
    const list = crypto.getCiphers();
    console.log(list.filter((name) => !name.includes('cbc-hmac')).join(), list !== crypto.getCiphers());
    for (const [name, size, iv] of [
      ['aes-128-cbc', 16, 16], ['aes-192-cbc', 24, 16], ['aes-256-cbc', 32, 16], ['AES-256-CBC', 32, 16], ['aes256', 32, 16],
      ['aes-128-ctr', 16, 16], ['aes-256-ctr', 32, 16], ['aes-256-cfb', 32, 16], ['aes-256-cfb8', 32, 16], ['aes-256-ofb', 32, 16],
      ['aes-128-ecb', 16, null], ['aes-256-ecb', 32, null], ['des-ede3-cbc', 24, 8], ['aes-256-xts', 64, 16],
      ['camellia-256-cbc', 32, 16], ['aria-256-cbc', 32, 16], ['sm4-cbc', 16, 16], ['chacha20', 32, 16],
    ]) attempt(name, () => box(name, size, iv));
    for (const [name, size, iv, options] of [
      ['aes-128-gcm', 16, 12], ['aes-192-gcm', 24, 12], ['aes-256-gcm', 32, 12], ['aes-256-gcm', 32, 16], ['aes-256-gcm', 32, 12, { authTagLength: 16 }],
      ['aes-256-gcm', 32, 12, { authTagLength: 12 }], ['chacha20-poly1305', 32, 12, { authTagLength: 16 }],
      ['aes-256-ccm', 32, 12, { authTagLength: 16 }], ['aes-256-ocb', 32, 12, { authTagLength: 16 }],
    ]) attempt(name, () => box(name, size, iv, options, 'header'));

    const key = bytes(32), iv = bytes(12, 9), cbc = bytes(16, 9);
    const sealed = () => { const c = createCipheriv('aes-256-gcm', key, iv); const out = c.update('secret', 'utf8', 'hex') + c.final('hex'); return { out, tag: c.getAuthTag() }; };
    const { out, tag } = sealed();
    const open = (edit) => { const d = createDecipheriv('aes-256-gcm', edit.key ?? key, edit.iv ?? iv); if (edit.aad) d.setAAD(edit.aad); if (edit.tag !== null) d.setAuthTag(edit.tag ?? tag); return d.update(edit.out ?? out, 'hex', 'utf8') + d.final('utf8'); };
    attempt('gcm opens', () => open({}));
    attempt('gcm other tag', () => open({ tag: Buffer.alloc(16) }));
    attempt('gcm other key', () => open({ key: bytes(32, 2) }));
    attempt('gcm other text', () => open({ out: '00' + out.slice(2) }));
    attempt('gcm extra aad', () => open({ aad: Buffer.from('x') }));
    attempt('gcm no tag', () => open({ tag: null }));
    attempt('gcm tag of 3', () => open({ tag: Buffer.alloc(3) }));
    attempt('gcm tag as string', () => createDecipheriv('aes-256-gcm', key, iv).setAuthTag(tag.toString('hex'), 'hex').update(out, 'hex', 'utf8'));
    attempt('gcm tag before final', () => createCipheriv('aes-256-gcm', key, iv).getAuthTag());
    attempt('gcm authTagLength 5', () => createCipheriv('aes-256-gcm', key, iv, { authTagLength: 5 }));
    attempt('ccm without authTagLength', () => createCipheriv('aes-256-ccm', key, iv));
    attempt('getAuthTag of cbc', () => createCipheriv('aes-256-cbc', key, cbc).getAuthTag());
    attempt('cbc bad decrypt', () => { const d = createDecipheriv('aes-256-cbc', bytes(32, 2), cbc); const c = createCipheriv('aes-256-cbc', key, cbc); return d.update(Buffer.concat([c.update('x'), c.final()])) + d.final('utf8'); });
    attempt('cbc wrong length', () => { const d = createDecipheriv('aes-256-cbc', key, cbc); d.update(Buffer.alloc(5)); return d.final(); });
    attempt('cbc no padding', () => { const c = createCipheriv('aes-256-cbc', key, cbc).setAutoPadding(false); return Buffer.concat([c.update(Buffer.alloc(16)), c.final()]); });
    attempt('cbc no padding, 5 bytes', () => { const c = createCipheriv('aes-256-cbc', key, cbc); c.setAutoPadding(false); c.update('12345'); return c.final(); });
    attempt('key of 31', () => createCipheriv('aes-256-cbc', bytes(31), cbc));
    attempt('iv of 15', () => createCipheriv('aes-256-cbc', key, bytes(15)));
    attempt('gcm empty iv', () => createCipheriv('aes-256-gcm', key, ''));
    attempt('null iv', () => createCipheriv('aes-256-cbc', key, null));
    attempt('undefined iv', () => createCipheriv('aes-256-cbc', key));
    attempt('unknown cipher', () => createCipheriv('nope', key, cbc));
    attempt('no cipher', () => createCipheriv(undefined, key, cbc));
    attempt('null key', () => createCipheriv('aes-256-cbc', null, cbc));
    attempt('string key', () => createCipheriv('aes-256-cbc', 'k'.repeat(32), 'i'.repeat(16)).update('x'.repeat(16), 'utf8', 'hex'));
    attempt('KeyObject', () => createCipheriv('aes-256-cbc', createSecretKey(key), cbc).final('hex'));
    attempt('final twice', () => { const c = createCipheriv('aes-256-cbc', key, cbc); c.final(); return c.final(); });
    attempt('update after final', () => { const c = createCipheriv('aes-256-cbc', key, cbc); c.final(); return c.update('x'); });
    attempt('two output encodings', () => { const c = createCipheriv('aes-256-cbc', key, cbc); c.update('x'.repeat(16), 'utf8', 'hex'); return c.final('base64'); });
    attempt('update of a number', () => createCipheriv('aes-256-cbc', key, cbc).update(5));
    attempt('update of a view', () => createCipheriv('aes-256-cbc', key, cbc).update(new Uint16Array(16)));
    attempt('without new', () => crypto.Cipheriv('aes-256-cbc', key, cbc).final('hex'));
    // openpgp 6 calls the factories with new once getCiphers() names its cipher.
    for (const [name, ...args] of [['createCipheriv', 'aes-128-ecb', bytes(16), null], ['createDecipheriv', 'aes-128-ecb', bytes(16), null]])
      attempt('new ' + name, () => new crypto[name](...args).update(bytes(32)));
    for (const [name, ...args] of [['scryptSync', 'p', 's', 8], ['pbkdf2Sync', 'p', 's', 1, 8, 'sha256'], ['getCipherInfo', 'aes-128-ecb'], ['getCiphers']])
      attempt('new ' + name, () => new crypto[name](...args));
    console.log(crypto.getCiphers.name === '', Object.hasOwn(crypto.getCiphers, 'prototype'));
    attempt('createCipher', () => typeof crypto.createCipher);
    const one = createCipheriv('aes-256-cbc', key, cbc);
    console.log(one instanceof crypto.Cipheriv, one instanceof Transform, one instanceof crypto.Decipheriv, one.constructor.name, crypto.Cipheriv.length, createCipheriv.name, createCipheriv.length, createDecipheriv.length);
    for (const args of [['aes-256-gcm'], ['AES-128-CBC'], [427], ['aes-256-gcm', { ivLength: 20 }], ['aes-256-cbc', { keyLength: 16 }], ['nope'], ['chacha20-poly1305'], ['aes-128-ecb']]) attempt('info ' + JSON.stringify(args), () => getCipherInfo(...args));
    attempt('info null', () => getCipherInfo(null));

    const plain = Buffer.concat(Array.from({ length: 40 }, (_, i) => bytes(5000, i)));
    const chunks = [];
    pipeline(Readable.from([plain.subarray(0, 70000), plain.subarray(70000)]), createCipheriv('aes-256-ctr', key, cbc), createDecipheriv('aes-256-ctr', key, cbc), async function* (source) { for await (const chunk of source) chunks.push(chunk); }, (error) => {
      console.log('pipeline', error, Buffer.concat(chunks).equals(plain));
      const bad = createDecipheriv('aes-256-gcm', key, iv).setAuthTag(Buffer.alloc(16));
      bad.on('error', (e) => console.log('stream', fail(e))).on('close', () => console.log('closed')).resume();
      bad.end(Buffer.from(out, 'hex'));
      const written = createCipheriv('aes-256-cbc', key, cbc);
      written.on('readable', () => { let c; while ((c = written.read()) !== null) console.log('read', c); }).on('end', () => console.log('end'));
      written.setEncoding('hex');
      written.write('some text');
      written.end();
    });
  `,
};

export default c;
