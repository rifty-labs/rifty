process.on('exit', (c) => console.log('exit', c));
process.on('uncaughtException', (e) => console.log('ue', e.message));
Promise.resolve().then(() => {
  process.nextTick(() => {
    throw new Error('a');
  });
  process.nextTick(() => console.log('t2'));
  Promise.resolve().then(() => console.log('job'));
});
