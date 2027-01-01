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
  await row('bind({ exclusive: true, port: 0 }, null)', (s) =>
    s.bind({ exclusive: true, port: 0 }, null),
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
  for (const [form, args] of [
    ['implicit', [implicit()]],
    ['implicit, null', [implicit(), null]],
    ['0', [0]],
  ]) {
    await row(`new Proxy(s, {}).bind(${form})`, (s) => new Proxy(s, {}).bind(...args));
    await row(`Object.create(s).bind(${form})`, (s) => Object.create(s).bind(...args));
  }
  await row(
    'reusePort, new Proxy(s, {}).bind(0)',
    (s) => new Proxy(s, {}).bind(0),
    () => udp4({ reusePort: true }),
  );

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
  await row('bind(1.5)', (s) => s.bind(1.5));
  await row('bind(80)', (s) => s.bind(80));
})();
