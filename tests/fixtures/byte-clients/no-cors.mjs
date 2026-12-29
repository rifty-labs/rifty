// The program's own `fetch` (importing undici puts its dispatcher under it) to a site without CORS.
const origin = process.argv[2];
process.removeAllListeners('warning');
const told = [];
process.on('warning', ({ code, message }) =>
  told.push(`${code} ${message.replace(origin, 'ORIGIN').slice(0, 28)}`),
);
for (const path of ['/closed', '/moved']) {
  const { name, message, cause } = await fetch(origin + path).catch((error) => error);
  const why = cause.message.replace(origin, 'ORIGIN').slice(0, 33);
  console.log('fetch', path, name, message, '|', why);
}
console.log(told.join());
