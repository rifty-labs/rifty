import type { ParityCase } from '../../src/types.ts';

/** `node:dns` constants, and the setting of the order of addresses. */
export default {
  kind: 'cjs',
  code: `
const dns = require('node:dns');
for (const module of [dns, require('node:dns/promises')])
  console.log(JSON.stringify(Object.entries(module).filter(([, value]) => typeof value === 'string' || typeof value === 'number')));
console.log(dns.setDefaultResultOrder === dns.promises.setDefaultResultOrder, dns.setDefaultResultOrder.name, dns.setDefaultResultOrder.length);
console.log(dns.getDefaultResultOrder.name, dns.getDefaultResultOrder.length, Object.getOwnPropertyNames(dns.getDefaultResultOrder).join(), Object.getOwnPropertyNames(dns.setDefaultResultOrder).join());
console.log(dns.getDefaultResultOrder(), dns.setDefaultResultOrder('ipv4first'), dns.getDefaultResultOrder(), dns.promises.getDefaultResultOrder());
for (const order of ['ipv6first', 'verbatim', 'x', undefined, 4]) {
  try {
    dns.setDefaultResultOrder(order);
    console.log(dns.getDefaultResultOrder());
  } catch (error) {
    console.log(error.name, error.code, error.message);
  }
}
`,
} satisfies ParityCase;
