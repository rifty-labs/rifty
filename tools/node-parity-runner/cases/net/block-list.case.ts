import type { ParityCase } from '../../src/types.ts';

// `http` mode registers @riftydev/net's builtins for guest `node:net`.
const c: ParityCase = {
  kind: 'http',
  code: `
    const net = require('node:net');
    const { inspect } = require('node:util');
    const said = (label, run) => {
      try { console.log(label, run()); }
      catch (e) { console.log(label, 'THROWS', e.name, e.code, e.message, Object.keys(e), String(e)); }
    };
    for (const name of ['BlockList', 'SocketAddress']) {
      const { get, set, enumerable, configurable } = Object.getOwnPropertyDescriptor(net, name);
      console.log(name, typeof get, set, enumerable, configurable, net[name] === net[name],
        net[name].name, net[name].length, Object.getOwnPropertyNames(net[name]), Object.getOwnPropertyNames(net[name].prototype));
    }

    // The documented example, then what a proxy's list of private networks holds (dd-trace, nx).
    const list = new net.BlockList();
    list.addAddress('123.123.123.123');
    list.addRange('10.0.0.1', '10.0.0.10');
    list.addSubnet('8592:757c:efae:4e45::', 64, 'ipv6');
    for (const args of [['123.123.123.123'], ['10.0.0.3'], ['10.0.0.11'], ['222.111.111.222'],
      ['::ffff:7b7b:7b7b', 'ipv6'], ['::ffff:123.123.123.123', 'ipv6'], ['8592:757c:efae:4e45::1', 'IPv6'],
      ['8592:757c:efae:4e46::1', 'ipv6'], ['nonsense'], ['1.2.3.4', 'ipv9'], ['']])
      said('check ' + args, () => list.check(...args));
    console.log(list, list.rules, JSON.stringify(list), inspect({ list }, { depth: 0 }), inspect({ deep: { list } }, { depth: 1 }));
    const copy = new net.BlockList();
    copy.fromJSON(JSON.stringify(list));
    copy.fromJSON(['Address: IPv6 ::1', 'nothing here']);
    console.log(copy.rules, copy.check('::1', 'ipv6'), copy.check('10.0.0.10'));
    class Own extends net.BlockList {}
    console.log(new Own().check('1.1.1.1'), net.BlockList.isBlockList(new Own()), net.BlockList.isBlockList({}),
      net.BlockList.isBlockList(null), net.SocketAddress.isSocketAddress(new net.SocketAddress()));

    const wrong = [
      ['addAddress', 1], ['addAddress', '1.2.3'], ['addAddress', '1.2.3.4', 5], ['addAddress', '1.2.3.4', 'ipv6'],
      ['addAddress', '01.2.3.4'], ['addAddress', '1.2.3.4', 'x'], ['addRange', '10.0.0.2', '10.0.0.1'],
      ['addRange', '10.0.0.2', 3], ['addSubnet', '10.0.0.0', 33], ['addSubnet', '10.0.0.0', -1],
      ['addSubnet', '10.0.0.0', 1.5], ['addSubnet', '10.0.0.0', '8'], ['addSubnet', '::', 129, 'ipv6'],
      ['addSubnet', '10.0.0.0'], ['check', 5], ['check', '1.2.3.4', 6], ['fromJSON', 5], ['fromJSON', [5]], ['fromJSON', '{}'],
    ];
    for (const [method, ...args] of wrong) said(method + ' ' + JSON.stringify(args), () => new net.BlockList()[method](...args));

    for (const options of [undefined, {}, { address: '1.2.3.4', port: 80 }, { family: 'ipv6' }, { family: 'IPV6', address: '::1', port: '80', flowlabel: 7 },
      { flowlabel: 7 }, { address: 'fe80::1%eth0', family: 'ipv6' }, null, 5, { family: 'x' }, { family: 4 }, { address: 5 }, { address: 'x' },
      { port: 65536 }, { port: 'x' }, { port: ' ' }, { port: -1 }, { family: 'ipv6', flowlabel: -1 }, { family: 'ipv6', flowlabel: 1.5 }, { flowlabel: 'x' }])
      said('address ' + inspect(options), () => {
        const a = new net.SocketAddress(options);
        return [a, JSON.stringify(a), a.address, a.port, a.family, a.flowlabel];
      });
    for (const text of ['1.2.3.4:80', '1.2.3.4', '[::1]:443', '[1:0::2]', '::1', 'host:80', '1.2.3.4:99999', '0x7f.1:5', ''])
      said('parse ' + text, () => net.SocketAddress.parse(text));
    said('parse 5', () => net.SocketAddress.parse(5));

    // A wrong \`blockList\` is Node's error where Node looks at it.
    for (const blockList of [{}, 'x', null, 0]) {
      said('createServer ' + inspect(blockList), () => net.createServer({ blockList }).constructor.name);
      if (!blockList) continue;
      said('connect ' + inspect(blockList), () => net.connect({ port: 1, blockList }));
      said('connect a path ' + inspect(blockList), () => net.connect({ path: 'nobody', blockList }));
      said('Socket ' + inspect(blockList), () => new net.Socket({ blockList }));
    }
    // \`socket.connect\` does not read the option, and reads the others off the program's object.
    class Address { #port = 1; get port() { return this.#port; } get blockList() { console.log('read'); return {}; } }
    said('socket.connect an instance', () => new net.Socket().on('error', () => {}).connect(new Address()).destroy().destroyed);
    for (const blockList of [{}, 'x', list]) {
      const socket = new net.Socket().on('error', () => {});
      said('socket.connect ' + inspect(blockList), () => [socket.connect({ port: 1, blockList }) === socket, socket.blockList]);
      socket.destroy();
    }
    const nobody = net.connect({ path: 'nobody', blockList: list }).on('error', () => {});
    console.log(nobody.blockList === list, 'blockList' in net.connect({ path: 'nobody' }).on('error', () => {}));
  `,
};

export default c;
