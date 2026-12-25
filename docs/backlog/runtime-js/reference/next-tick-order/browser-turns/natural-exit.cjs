process.on('exit', () => console.log('exit'));
(async () => {
  await 1;
  process.nextTick(async () => {
    console.log('t1');
    await 1;
    process.nextTick(() => {
      console.log('t2');
      setTimeout(() => {
        console.log('timer');
        Promise.resolve().then(() => process.nextTick(() => console.log('t3')));
      });
    });
  });
})();
