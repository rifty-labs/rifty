import type { ParityCase } from '../../src/types.ts';

// `nodemailer` maps the host of its `smtp://` URL so.
export default {
  code: `
    const url = require('node:url');
    const show = (f) => { try { return JSON.stringify(f()); } catch (e) { return [e.name, e.code, e.message].join(' '); } };
    for (const name of ['domainToASCII', 'domainToUnicode']) {
      const f = url[name];
      console.log(f.name, f.length, show(() => f()));
      for (const domain of [
        'español.com', '中文.com', 'xn--fiq228c.com', 'XN--maana-pta.com', 'mañana.xn--fiq228c', 'faß.de', 'ａ.com',
        'xn--iñvalid.com', 'xn--a', '\\u00ad', '\\ud800', 'localhost', 'EXAMPLE.com', 'smtp.gmail.com.', 'a..b', '.', 'a_b', '-a',
        '', '127.1', '0x7f.1', '5', '1.2.3.4.5', '256.256.256.256', '[::1]', '::1', '[::1]:80', '[::1]x', '[::1', '[::ffff:1.2.3.4]', '%5B::1%5D',
        'a b', ' a', 'a ', '\\ta\\n', 'a*b', 'a<b', 'a|b', 'a^b', 'a\\0b', 'a%41', 'a%2fb', 'a%40b', 'a%zz',
        'a/b', 'a\\\\b', 'a?b', 'a#b', '/', '//a', 'a/@b', 'a/b:80', 'a:80', 'a:', 'a@b', '@b', 'a:b@c', 'http://a.com',
        undefined, null, 5, { toString: () => 'Ü.de' }, Symbol('s'),
      ]) console.log(show(() => String(domain)), show(() => f(domain)));
    }
  `,
} satisfies ParityCase;
