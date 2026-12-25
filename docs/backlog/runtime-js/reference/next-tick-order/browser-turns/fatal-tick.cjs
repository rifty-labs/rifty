process.on('exit', (c) => console.log('exit', c));
setTimeout(() => console.log('timer'), 5);
Promise.resolve().then(() => {
  process.nextTick(() => {
    throw new Error('fatal');
  });
  process.nextTick(() => console.log('t2'));
});
