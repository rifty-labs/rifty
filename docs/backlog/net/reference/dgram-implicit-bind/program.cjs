// Every row: a fresh socket, the call, what it says within 40 ms. `run.mts` runs it in Node and in rifty.
const dgram = require('node:dgram');
const { Socket } = dgram;
const { bind } = Socket.prototype;
const implicit = () => ({ port: 0, exclusive: true });
const udp4 = (options) => dgram.createSocket({ type: 'udp4', ...options });
const told = (error, value) =>
  error ? [error.name, error.code, error.message].filter(Boolean).join(' ') : `ok ${value}`;

async function row(name, call, make = udp4) {
  const socket = make();
  const said = [];
  const say = (what) => said.push(what);
  socket.on('error', (error) => say(`'error' ${told(error)}`));
  socket.on('listening', () => say("'listening'"));
  socket.on('connect', () => say("'connect'"));
  try {
    await call(socket, say);
  } catch (error) {
    say(`throws ${told(error)}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 40));
  console.log(`${name}: ${said.join(', ') || 'nothing'}`);
  try {
    socket.close();
  } catch {}
}
/** The socket's `bind` is the program's: it calls Node's later. */
const late = () => {
  const socket = udp4();
  socket.bind = function (...args) {
    process.nextTick(() => bind.apply(this, args));
    return this;
  };
  return socket;
};
const sent = (say) => (error, size) => say(`send: ${told(error, size)}`);

(async () => {
  console.log('# the forms that pass, one that does not');
  await row('bind(implicit, null)', (s) => s.bind(implicit(), null));
  await row('bind(implicit, null, null)', (s) => s.bind(implicit(), null, null));
  await row('bind(implicit, null, cb)', (s, say) =>
    s.bind(implicit(), null, () => say('callback')),
  );
  await row("bind(implicit, null, 'x')", (s) => s.bind(implicit(), null, 'x'));
  await row('bind({ exclusive: true, port: 0 }, null)', (s) =>
    s.bind({ exclusive: true, port: 0 }, null),
  );
  await row('bind({ ...implicit, [Symbol()]: 1 }, null)', (s) =>
    s.bind({ ...implicit(), [Symbol()]: 1 }, null),
  );
  await row('bind(inherited implicit with two keys of its own, null)', (s) =>
    s.bind(Object.assign(Object.create(implicit()), { a: 1, b: 2 }), null),
  );
  await row(
    'udp6, bind(implicit, null)',
    (s) => s.bind(implicit(), null),
    () => dgram.createSocket('udp6'),
  );
  await row('bind(implicit)', (s) => s.bind(implicit()));
  await row('bind(implicit, null), a datagram of this program', (s, say) => {
    s.on('message', (message) => say(`'message' ${message}`));
    s.on('listening', () => {
      const other = udp4();
      other.send('x', s.address().port, '127.0.0.1', (error, size) => {
        sent(say)(error, size);
        other.close();
      });
    });
    s.bind(implicit(), null);
  });

  console.log('# a receiver that is not the socket');
  const receivers = [
    ['new Proxy(s, {})', (s) => new Proxy(s, {})],
    ['Object.create(s)', (s) => Object.create(s)],
  ];
  for (const [name, of] of receivers) {
    for (const [form, args] of [
      ['implicit', [implicit()]],
      ['implicit, null', [implicit(), null]],
      ['{ exclusive: true }', [{ exclusive: true }]],
      [
        "{ port: 0, exclusive: 1, address: '127.0.0.1' }",
        [{ port: 0, exclusive: 1, address: '127.0.0.1' }],
      ],
      ['{ port: 41234, exclusive: true }', [{ port: 41234, exclusive: true }]],
      ['0', [0]],
    ])
      await row(`${name}.bind(${form})`, (s) => of(s).bind(...args));
    await row(
      `reusePort, ${name}.bind(0)`,
      (s) => of(s).bind(0),
      () => udp4({ reusePort: true }),
    );
  }

  console.log("# another socket's handle");
  await row('bind(other._handle, cb), a datagram of this program', async (s, say) => {
    const other = udp4();
    await new Promise((resolve) => other.send('x', 9, resolve));
    const { port } = other.address();
    s.on('message', (message) => say(`'message' ${message}`));
    s.bind(other._handle, () => say('callback'));
    say(s.address().port === port ? "the other's port" : 'another port');
    const sender = udp4();
    sender.send('x', port, '127.0.0.1', (error, size) => {
      sent(say)(error, size);
      sender.close();
    });
  });

  await row('bind({ recvStart() {}, close() {} })', (s) => s.bind({ recvStart() {}, close() {} }));

  console.log('# a lookup that throws and calls back');
  const throwing = (options) => () =>
    udp4({
      lookup(_host, _family, callback) {
        process.nextTick(callback, null, '127.0.0.1', 4);
        throw new Error('lookup');
      },
      ...options,
    });
  await row('bind(implicit)', (s) => s.bind(implicit()), throwing());
  await row('bind({ exclusive: true })', (s) => s.bind({ exclusive: true }), throwing());
  await row(
    'bind({ port: 41234, exclusive: true })',
    (s) => s.bind({ port: 41234, exclusive: true }),
    throwing(),
  );
  await row('bind(0)', (s) => s.bind(0), throwing());
  await row('reusePort, bind(0)', (s) => s.bind(0), throwing({ reusePort: true }));

  console.log("# the program's own bind under send and connect");
  await row('bind later, send', (s, say) => s.send('x', 9, sent(say)), late);
  await row('bind later, connect', (s) => s.connect(9), late);
  await row('bind with a callback, send', (s, say) => {
    s.bind = function (port, address) {
      return bind.call(this, port, address, () => say('callback'));
    };
    s.send('x', 9, sent(say));
  });

  console.log('# bind(implicit, null) of a socket whose send failed, and inside send');
  await row('send() throws, then bind', (s, say) => {
    try {
      s.send({}, 9);
    } catch (error) {
      say(`send throws ${error.code}`);
    }
    s.bind(implicit(), null);
  });
  await row('bind in a getter of the list', (s, say) => {
    const list = ['x'];
    Object.defineProperty(list, 0, {
      get() {
        if (!this.read) s.bind(implicit(), null);
        this.read = true;
        return 'x';
      },
    });
    s.send(list, 9, sent(say));
  });

  console.log('# other differences of bind');
  await row('bind(0, cb), listeners added', (s, say) => {
    const count = () => ['listening', 'error'].map((event) => s.listenerCount(event));
    const before = count();
    s.bind(0, () => {});
    say(
      count()
        .map((now, i) => now - before[i])
        .join(' and '),
    );
  });
  await row("new Proxy(s, {}).bind({ exclusive: true, address: '1.2.3.4' })", (s) =>
    new Proxy(s, {}).bind({ exclusive: true, address: '1.2.3.4' }),
  );
  await row('bind(0), then new Proxy(s, {}).bind(implicit)', async (s, say) => {
    s.bind(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    say('then');
    new Proxy(s, {}).bind(implicit());
  });
  await row('bind(1.5)', (s) => s.bind(1.5));
  await row('bind(80)', (s) => s.bind(80));
})();
