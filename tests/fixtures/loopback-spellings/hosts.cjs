// Every spelling of a loopback host (C07), and `*.localhost`: the user's machine.
const fullwidth = (text) =>
  text.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
// [the host as options take it, as a URL names it]
module.exports = [
  ...[
    '127.1',
    '127.0.1',
    '0x7f.1',
    '0x7f.0.0.1',
    '0177.0.0.1',
    '2130706433',
    '0x7f000001',
    '017700000001',
  ],
  ...[
    '0X7F.0.0.01',
    '127.0.0.01',
    '127.65535',
    '127.3.4.5',
    '127.255.255.254',
    '0',
    '0.0.0.0',
    '127.0.0.1',
  ],
  ...[
    'LOCALHOST',
    'LocalHost',
    'localhost.',
    'LOCALHOST.',
    fullwidth('localhost'),
    fullwidth('LOCALHOST'),
  ],
  ...[
    fullwidth('127.0.0.1'),
    'localhost\u3002',
    '127.0.0.1.',
    '127.1.',
    '0.0.0.0.',
    '%6Cocalhost',
    '127%2E0.0.1',
  ],
  // A URL drops the tab and takes the user for its own part.
  ...['127.0.0.1\t', 'local\thost', 'own@127.1'],
  ...[
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:0:0:1',
    '::ffff:0.0.0.0',
    'foo.localhost',
  ],
].map((host) => [host, host.includes(':') ? `[${host}]` : host]);
