/** `end()` of every kind with the socket closed right behind it, before its FIN is out or after. */
export const END_MOMENTS = `
  const moments = {
    'at once': (run) => run(),
    'in a tick': (run) => process.nextTick(run),
    'in a promise job': (run) => Promise.resolve().then(run),
    'in an immediate': (run) => setImmediate(run),
    'finished': (run, socket) => socket.once('finish', run),
  };
  const ends = {
    'end()': (socket) => socket.end(),
    'end(bytes)': (socket) => socket.end('bytes'),
    'write(), end()': (socket) => { socket.write('by'); socket.end('tes'); },
    'end(100 kB)': (socket) => socket.end(Buffer.alloc(100_000)),
    'destroySoon()': (socket) => socket.destroySoon(),
  };
  const soon = ['at once', 'in a tick', 'in a promise job'];
  /** ready: when to go on, of an end that leaves what came unread. */
  const call = (socket, end, moment, close, ready) => {
    const go = () => {
      ends[end](socket);
      moments[moment](close, socket);
    };
    socket.on('error', () => {});
    if (!ready) return go(socket.resume());
    ready(go);
    socket.pause();
  };
  /** All a socket hears; sent: it writes first, and what it wrote is there. */
  const heard = (socket, sent) => new Promise((over) => {
    const told = [];
    let bytes = 0;
    if (sent) socket.write('request', sent);
    socket.on('data', (data) => (bytes += data.length)).on('end', () => told.push('end'));
    socket.on('error', (error) => told.push(error.message));
    socket.on('close', (failed) => over([bytes, ...told, 'close ' + failed].join(', ')));
  });
  const rows = [];
  for (const end of Object.keys(ends)) for (const moment of Object.keys(moments)) rows.push([end, moment, '']);
  // Later ones: net/path-socket-differences.
  for (const end of Object.keys(ends)) for (const moment of soon) rows.push([end, moment, 'unread']);
`;
