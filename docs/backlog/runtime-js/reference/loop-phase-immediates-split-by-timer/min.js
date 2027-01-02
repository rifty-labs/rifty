// A 5 ms timer and two immediates queued in one turn (a timer's callback), then 20 ms of work.
setTimeout(() => {
  const log = [];
  setTimeout(() => log.push('timer'), 5);
  setImmediate(() => log.push('imm1'));
  setImmediate(() => log.push('imm2'));
  setTimeout(() => console.log(log.join()), 60);
  for (const from = Date.now(); Date.now() - from < 20; );
}, 1);
