process.on('uncaughtException', (e) => {
  console.log('ue', e.message);
});
setTimeout(() => {
  process.nextTick(() => console.log('t'));
  Promise.resolve().then(() => console.log('p'));
  throw new Error('x');
});
