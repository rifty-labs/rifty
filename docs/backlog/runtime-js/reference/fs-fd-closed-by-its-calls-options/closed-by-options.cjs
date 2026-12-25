// Run: node closed-by-options.cjs, in an empty directory. Node v24.16.0: `fstat EBADF fstat`, `write EBADF write`.
const fs = require('node:fs');
const show = (name, call) => {
  fs.writeFileSync('g.txt', 'x');
  const fd = fs.openSync('g.txt', 'r+');
  try {
    console.log(name, call(fd));
  } catch (e) {
    console.log(name, e.code, e.syscall);
  }
};
show(
  'fstat',
  (fd) =>
    fs.fstatSync(fd, {
      get bigint() {
        fs.closeSync(fd);
        return false;
      },
    }).size,
);
show('write', (fd) =>
  fs.writeSync(fd, Buffer.from('ab'), {
    get length() {
      fs.closeSync(fd);
      return 0;
    },
  }),
);
