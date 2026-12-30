import type { ParityCase } from '../../src/types.ts';

/** `dns.Resolver` and `dns.promises.Resolver`: Node's class over a channel of its own; what it says of itself, with no server asked. */
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const dns = require('node:dns');
    const E = (e) => [e.name, e.code, e.errno, e.syscall, e.hostname, e.message].join(' ');
    console.log(Object.keys(dns).join(), Object.keys(dns.promises).join());
    const said = (label, run) => { try { console.log(label, run()); } catch (e) { console.log(label, 'threw', E(e)); } };
    const owns = (o) => Object.getOwnPropertyNames(o).join();
    const both = { callback: dns.Resolver, promise: dns.promises.Resolver };
    console.log(dns.Resolver === dns.promises.Resolver, require('node:dns/promises').Resolver === dns.promises.Resolver);
    for (const from of [dns, dns.promises])
      for (const name of ['Resolver', 'setServers', 'getServers']) {
        const { value, ...how } = Object.getOwnPropertyDescriptor(from, name);
        console.log(name, value.name, value.length, JSON.stringify(how));
      }
    (async () => {
      for (const [kind, Resolver] of Object.entries(both)) {
        console.log(kind, owns(Resolver.prototype), owns(Object.getPrototypeOf(Resolver.prototype)), Object.getPrototypeOf(Resolver).name);
        for (const name of Object.keys(Resolver.prototype)) console.log(name, Resolver.prototype[name].name, Resolver.prototype[name].length);
        said('without new', () => Resolver());
        for (const options of [undefined, null, {}, { timeout: 5, tries: 1 }, { timeout: -2 }, { timeout: 'x' }, { timeout: 1.5 }, { tries: 0 }, { tries: '3' }, { maxTimeout: -1 }, { maxTimeout: 10 }])
          said('options ' + JSON.stringify(options), () => new Resolver(options) instanceof Resolver);
        class Own extends Resolver { resolve4(...args) { console.log('own', args[0]); return super.resolve4(...args); } }
        const own = new Own();
        console.log(Object.keys(own), own.constructor.name);

        const at = new Resolver();
        for (const servers of [['1.1.1.1'], ['1.1.1.1:53', '8.8.8.8:5353'], ['[2001:db8::1]:54', '2001:db8::1', '[::1]'], ['::ffff:1.2.3.4'], [], ['0:0:0:0:0:0:0:1'], ['1.1.1.1:99999'], ['1.1.1.1', '1.1.1.1']])
          said('servers ' + servers, () => { at.setServers(servers); return at.getServers(); });
        at.setServers(['1.1.1.1:5']);
        for (const servers of [undefined, null, 'x', {}, [5], ['x'], ['example.com'], ['1.1.1.1', 'localhost:53'], ['[1.2.3.4]:5'], ['1.1.1.1:'], [''], ['1.2.3']])
          said('bad servers ' + JSON.stringify(servers), () => at.setServers(servers));
        console.log('kept', at.getServers());
        const given = ['9.9.9.9'];
        at.setServers(given);
        given.push('8.8.8.8');
        at.getServers().push('x');
        console.log(at.getServers(), new Resolver().getServers().length > 0);

        for (const local of [[], [5], ['x'], ['0.0.0.0'], ['0.0.0.0', '::0'], ['::0', '0.0.0.0'], ['1.2.3.4', '5.6.7.8'], ['::1', '::2'], ['::1', 'x'], ['1.2.3.4', 5], ['1.2.3.4', undefined]])
          said('local ' + JSON.stringify(local), () => at.setLocalAddress(...local));

        const ask = (from, name, ...args) => new Promise((resolve) => {
          if (kind === 'promise') from[name](...args).then((found) => resolve(['found', found]), (e) => resolve(['error', E(e)]));
          else { const made = from[name](...args, (e, ...found) => resolve(e ? ['error', E(e)] : ['found', ...found])); console.log('made', made?.constructor.name, made?.hostname, made?.bindingName, made?.ttl); }
        });
        console.log(await ask(own, 'resolve4', 'localhost'));
        console.log(await ask(own, 'resolve6', 'localhost', { ttl: true }));
        console.log(await ask(own, 'resolve', 'localhost', 'A'), await ask(own, 'resolve', 'localhost', 'AAAA'));
        said('type', () => own.resolve('x', 'Q', () => {}));
        said('name', () => own.resolveTxt(5, () => {}));
        if (kind === 'callback') said('reverse of a name', () => own.reverse('nobody', () => {}));
        else console.log('reverse of a name', await ask(own, 'reverse', 'nobody'));

        // Nobody answers at that port.
        const gone = new Resolver();
        gone.setServers(['127.0.0.1:1']);
        const waits = [ask(gone, 'resolve4', 'a.example'), ask(gone, 'resolveTxt', 'b.example'), ask(gone, 'reverse', '1.2.3.4')];
        said('servers while it asks', () => gone.setServers(['1.1.1.1']));
        console.log(gone.getServers());
        let late = false;
        Promise.race(waits).then(() => { late = true; });
        said('cancel', () => gone.cancel());
        await null; await null; await null;
        console.log('told at once', late);
        for (const heard of await Promise.all(waits)) console.log(heard);
        said('servers after', () => { gone.setServers(['1.1.1.1']); return gone.getServers(); });
        try { await Resolver.prototype.resolve4.call({}, 'x', () => {}); } catch (e) { console.log('no channel', E(e)); }
      }

      // Three things of one request: its receiver, its async context, and that no servers keep nothing waiting.
      const store = new (require('node:async_hooks').AsyncLocalStorage)();
      const r = new dns.Resolver();
      r.setServers([]);
      await new Promise((next) => { r.resolveTxt('a.example', (e) => { console.log('no servers', e instanceof Error); next(); }); said('set at once', () => r.setServers(['127.0.0.1:1'])); });
      await new Promise((next) => { const req = r.resolveTxt('a.example', function () { 'use strict'; console.log('receiver', this === req); next(); }); });
      await new Promise((next) => {
        store.run('ask', () => r.resolve4('a.example', (e) => { console.log(e.code, store.getStore()); next(); }));
        store.run('cancel', () => r.cancel());
      });
      const before = dns.getServers().join();
      // The module's functions were bound before.
      for (const { prototype } of [dns.Resolver, dns.promises.Resolver]) {
        const { resolve4 } = prototype;
        prototype.resolve4 = () => { throw new Error('patched'); };
        console.log(await new Promise((resolve) => dns.resolve4('localhost', (e, found) => resolve([e, found]))));
        console.log(await dns.promises.resolve4('localhost'));
        prototype.resolve4 = resolve4;
      }
      dns.setServers(['1.2.3.4', '[::1]:55']);
      console.log(dns.getServers(), dns.promises.getServers());
      dns.promises.setServers(['5.6.7.8']);
      console.log(dns.getServers(), dns.promises.getServers());
      said('bad', () => dns.setServers(['x']));
      said('a later one has the machine\\'s', () => new dns.Resolver().getServers().join() === before);
      const { getServers: named, Resolver: Named } = await import('node:dns/promises');
      console.log(named(), Named === dns.promises.Resolver);
    })();
  `,
};

export default c;
