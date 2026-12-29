import { expect, it } from 'vitest';
import { isLoopbackHost } from '../src/index.ts';

/**
 * ADR-0676 §1. The spellings a URL parser gives, and those `http.request({ host })` takes as they are. The
 * IPv6 rows are Node v24.16.0's answers on Linux: its `net.connect` to a server of the same program at `::`.
 */
const OWN = {
  names: ['localhost', 'LOCALHOST', 'localhost.'],
  'IPv4, 127/8 and no machine': ['127.0.0.1', '127.0.0.2', '127.255.255.254', '0.0.0.0'],
  '::1': [
    ...['::1', '[::1]', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '0::1'],
    ...['::0:1', '::01', '::0001', '0:0::0:1', '::0.0.0.1'],
  ],
  '::': ['::', '[::]', '0:0:0:0:0:0:0:0', '::0', '0::', '0::0', '::0.0.0.0'],
  mapped: [
    ...['::ffff:127.0.0.1', '[::ffff:7f00:1]', '::FFFF:7F00:1', '0:0:0:0:0:ffff:127.0.0.2'],
    ...['0::ffff:7f00:1', '::ffff:0.0.0.0', '[::ffff:0:0]', '::ffff:0000:0000'],
    ...['0:0:0:0:0:ffff:0:0', '0:0:0:0:0:ffff:7f00:0', '0:0:0:0:0:ffff:7f00::'],
  ],
};

const OUTSIDE = {
  // Settled so: Node asks the machine's resolver.
  '*.localhost': ['app.localhost', 'outside.localhost', 'app.localhost.', 'a.b.localhost'],
  names: ['localhost.example.com', 'notlocalhost', 'localhost.localdomain', 'localhost..', ''],
  'no address, `net.isIP` says': [':1', ':::', '0:0:1', '0:0', '[::1', '::1]', '[]', '[localhost]'],
  IPv4: ['127.0.0.1.example.com', '1127.0.0.1', '128.0.0.1', '126.0.0.1', '0.0.0.1', '10.0.0.0'],
  'IPv6, no route': [
    ...['::10', '[::10]', '::11', '::2', '1::', '1::1', '::1:0', '::1:1', 'ffff::7f00:1'],
    ...['::127.0.0.1', '::7f00:1', '::ffff', '::ffff:0', '::ffff:1', '::ffff:0:0:0'],
    ...['::ffff:0:7f00:1', '0:0:0:0:ffff:0:7f00:1', '64:ff9b::7f00:1'],
  ],
  'IPv6, another machine': [
    ...['::ffff:0:1', '::ffff:1:0', '::ffff:7f0:1', '::ffff:8000:1', '::ffff:128.0.0.1', 'fe80::1'],
  ],
};

it.each(Object.entries(OWN))('the project itself: %s', (_, hosts) => {
  expect(hosts.filter((host) => !isLoopbackHost(host))).toEqual([]);
});

it.each(Object.entries(OUTSIDE))('an address outside: %s', (_, hosts) => {
  expect(hosts.filter(isLoopbackHost)).toEqual([]);
});
