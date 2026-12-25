const name = process.argv[2];
const timer = setInterval(() => {}, 1000);
process.on('SIGINT', () => {
  clearInterval(timer);
  console.log(`${name} stopped`);
});
console.log(`${name} up`);
