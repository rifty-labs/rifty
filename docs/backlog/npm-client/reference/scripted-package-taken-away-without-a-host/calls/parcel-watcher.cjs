const fs = require('node:fs');
const path = require('node:path');
const watcher = require('@parcel/watcher');
const dir = path.join(process.cwd(), 'watched');
fs.mkdirSync(dir, { recursive: true });
const late = setTimeout(() => {
  console.error('no event in 15 s');
  process.exit(1);
}, 15000);
let subscription;
watcher
  .subscribe(dir, async (error, events) => {
    if (error) {
      console.error(error);
      process.exit(1);
    }
    const event = events.find((e) => path.basename(e.path) === 'a.txt');
    if (!event) return;
    clearTimeout(late);
    console.log(`WORKS ${event.type} a.txt`);
    await subscription.unsubscribe();
  })
  .then(
    (s) => {
      subscription = s;
      setTimeout(() => fs.writeFileSync(path.join(dir, 'a.txt'), 'x'), 300);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
