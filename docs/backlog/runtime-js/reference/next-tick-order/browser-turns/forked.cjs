process.on('message', () => {
  const o = [];
  Promise.resolve().then(() => o.push('p'));
  process.nextTick(() => o.push('t'));
  setTimeout(() => process.send(o), 5);
});
