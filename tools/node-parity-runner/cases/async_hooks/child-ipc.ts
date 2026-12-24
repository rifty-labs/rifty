/** The program of `child-ipc*.case.ts`: which store each callback of a fork's channel reads. */
export const files = {
  'project/child.js': `
    const S = new (require('async_hooks').AsyncLocalStorage)();
    const g = () => String(S.getStore());
    const heard = [];
    process.once('message', () => {
      S.run('late', () => process.on('message', (m) => {
        if (m === 'end') return S.run('ender', () => process.disconnect());
        heard.push(m + ' ' + g());
        if (m !== 'last') return;
        process.on('disconnect', () => console.log(' disconnect', g()));
        S.run('sender', () => process.send('up', () => {
          heard.push('sent ' + g());
          process.send(heard, () => process.stdout.write('both sent'));
        }));
      }));
    });
  `,
};

export const program = `
  const { AsyncLocalStorage } = require('node:async_hooks');
  const { fork } = require('node:child_process');
  const S = new AsyncLocalStorage();
  const g = () => String(S.getStore());
  const child = S.run('fork', () => fork('child.js', [], { silent: true }));
  child.on('exit', (code) => console.log('exit', code, g()));
  child.on('close', (code) => console.log('close', code, out, g()));
  child.on('disconnect', () => console.log('disconnect', g()));
  for (const m of ['first', 'second', 'last']) S.run('w-' + m, () => child.send(m, () => console.log('sent', m, g())));
  // Read before anybody listens: they wait for the listener.
  child.stdout.once('data', () => setTimeout(() => S.run('late', () => child.on('message', (m) => {
    console.log('message', JSON.stringify(m), g());
    // One tick takes out all that waited: what a listener enters, the next message reads.
    S.enterWith('entered');
    if (m !== 'up') child.send('end');
  })), 50));
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', () => {
    const other = S.run('fork 2', () => fork('child.js', [], { silent: true }));
    other.on('disconnect', () => console.log('own disconnect', g()));
    S.run('ender', () => other.disconnect());
    S.run('again', () => { other.on('error', (e) => console.log(e.code, g())); other.disconnect(); });
    S.run('closed', () => { other.send('x', (e) => console.log(e.code, g())); other.send('x'); });
  });
`;
