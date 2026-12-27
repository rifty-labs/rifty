import type { ParityCase } from '../../src/types.ts';

/** Addresses, ranges and subnets of both families from a seed, their text as Node prints it. */
const c: ParityCase = {
  kind: 'http',
  code: `
    const net = require('node:net');
    let seed = 20261227;
    // xorshift32: every bit of it moves (a multiplication of doubles loses the low ones).
    const next = (n) => {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      return (seed >>> 0) % n;
    };
    const pick = (list) => list[next(list.length)];
    const v4 = () => [pick([0, 1, 10, 127, 172, 192, 255]), pick([0, 16, 168, 255]), pick([0, 1, 255]), next(256)].join('.');
    const v6 = () => {
      const words = Array.from({ length: 8 }, () => pick(['0', '0', '0', '1', 'ffff', 'fe80', '0db8', 'Ab']));
      if (next(3) === 0) return '::ffff:' + v4();
      if (next(4) === 0) return words.slice(0, 6).join(':') + ':' + v4();
      if (next(6) === 0) return '0000:0000:0000:0000:0000:ffff:' + v4() + '%1';
      if (next(3) === 0) return words.join(':');
      const at = next(8);
      words.splice(at, 1 + next(8 - at));
      return words.slice(0, at).join(':') + '::' + words.slice(at).join(':');
    };
    const broken = (text) => {
      const at = next(text.length + 1);
      return text.slice(0, at) + pick([':', '.', '0', '::', 'g', ' ', '%', '1']) + text.slice(at + next(2));
    };
    const address = () => (next(2) ? ['ipv4', v4()] : ['ipv6', v6()]);
    const out = [];
    for (let i = 0; i < 600; i++) {
      const [family, text] = address();
      for (const one of [text, broken(text)])
        try { out.push(one + ' ' + new net.SocketAddress({ family, address: one }).address); }
        catch (e) { out.push(one + ' ' + e.code); }
    }
    for (let i = 0; i < 250; i++) {
      const list = new net.BlockList();
      const [family, text] = address();
      const at = (f, a) => new net.SocketAddress({ family: f, address: a });
      try {
        if (next(3) === 0) list.addAddress(text, family);
        else if (next(2)) list.addSubnet(text, next(family === 'ipv4' ? 33 : 129), family);
        else list.addRange(at(family, text), at(...address()));
      } catch (e) { out.push(e.message); continue; }
      const seen = [];
      for (let j = 0; j < 30; j++) { const [f, a] = address(); seen.push(+list.check(a, f)); }
      seen.push(+list.check(text, family));
      out.push(list.rules + ' ' + seen.join(''));
    }
    console.log(out.join('\\n'));
  `,
};

export default c;
