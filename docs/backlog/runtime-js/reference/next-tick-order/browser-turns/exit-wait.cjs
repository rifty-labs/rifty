process.on('exit', (c) => console.log('exit', c));
Promise.resolve().then(() => {
  process.nextTick(() => console.log('tick'));
  Promise.resolve().then(() => console.log('job'));
  process.exit(3);
});
