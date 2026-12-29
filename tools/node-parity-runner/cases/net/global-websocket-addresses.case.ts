/**
 * Every spelling the URL parser takes for a loopback `ws:` address is the project's: one missed dials the
 * user's machine. Told by the program's own `connect`, which the browser's socket never reaches.
 */
import type { ParityCase } from '../../src/types.ts';

const program = String.raw`
const net = require('node:net');
const plain = 'ws://127.0.0.1:2/';
const upTo = (code) => Array.from({ length: code }, (_, i) => String.fromCharCode(i));
const inside = ['\t', '\n', '\r'];
const spellings = {
  'before': upTo(0x21).map((c) => c + plain),
  'after': upTo(0x21).map((c) => plain + c),
  'between': inside.flatMap((c) => Array.from(plain, (_, i) => plain.slice(0, i) + c + plain.slice(i))),
  'of many': ['\x01 \t' + plain + ' \x1f\n', Array.from(plain).join('\r\n\t')],
  'not dropped inside': [0, 1, 0x0b, 0x1f, 0x20, 0x7f, 0xa0, 0xfeff].flatMap((c) => [0, 1, 4, 8].map((i) => plain.slice(0, i) + String.fromCharCode(c) + plain.slice(i))).slice(4),
  'scheme': ['WS:', 'wS:', 'http:', 'HTTP:'].map((scheme) => scheme + '//127.0.0.1:2/'),
  'slashes': ['', '/', '///', '////', '\\', '\\\\', '/\\', '\\/\\'].map((slashes) => 'ws:' + slashes + '127.0.0.1:2/'),
  'credentials': ['u@', 'u:p@', 'localhost.invalid@', ':@'].map((who) => 'ws://' + who + '127.0.0.1:2/'),
  'port': ['2', '0002', '2?q', '2#', '2\\p'].map((port) => 'ws://127.0.0.1:' + port),
  'host': [
    'localhost', 'LOCALHOST', 'l%6Fcalhost', '%6c%6f%63%61%6c%68%6f%73%74', '\uff4cocalhost', 'local\u00adhost', 'loc\talhost',
    '127.0.0.2', '127.255.255.254', '127.1', '127.0.1', '127.0.0.1.', '127.1.', '2130706433', '0x7f000001', '0X7F.1', '0177.0.0.1', '0x7f.0x0.0.01',
    '017700000001', '%31%32%37.1', '\uff11\uff12\uff17.1', '127\u30020\uff0e0\uff611', '0.0.0.0', '0', '0x0', '0.0',
    '[::1]', '[0:0:0:0:0:0:0:1]', '[::0.0.0.1]', '[0000::0001]', '[::ffff:127.0.0.1]', '[::FFFF:7f00:1]', '[0:0:0:0:0:ffff:127.9.9.9]',
  ].map((host) => 'ws://' + host + ':2/'),
};
const { connect } = net.Socket.prototype;
let count;
net.Socket.prototype.connect = function (...args) { count++; return connect.apply(this, args); };
for (const [name, addresses] of Object.entries(spellings)) {
  const told = new Map();
  for (const address of addresses) {
    count = 0;
    let said;
    try {
      const ws = new WebSocket(address);
      said = ws.url + ' connects: ' + count;
      ws.close();
    } catch ({ name }) { said = name; }
    told.set(said, [...(told.get(said) ?? []), address]);
  }
  for (const [said, list] of told) console.log(name, said, list.length, JSON.stringify(list));
}
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
