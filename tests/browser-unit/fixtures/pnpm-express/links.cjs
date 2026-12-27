// Preload (`--require`): each `link` call of this realm, its form and answer, as a line of
// `links.log` beside this file. Counts only; every call runs as without it.
const fs = require('node:fs');
const { join } = require('node:path');
const { threadId } = require('node:worker_threads');

const log = join(__dirname, 'links.log');
const note = (form, error) =>
  fs.appendFileSync(log, `${threadId} ${form} ${error ? error.code : 'ok'}\n`);
const { link, linkSync } = fs;
const promised = fs.promises.link;
fs.linkSync = function linkSync_(existingPath, newPath) {
  try {
    linkSync(existingPath, newPath);
  } catch (error) {
    note('sync', error);
    throw error;
  }
  note('sync');
};
fs.link = function link_(existingPath, newPath, callback) {
  link(existingPath, newPath, (error) => {
    note('callback', error);
    callback(error);
  });
};
fs.promises.link = function promisesLink(existingPath, newPath) {
  return promised(existingPath, newPath).then(
    () => note('promise'),
    (error) => {
      note('promise', error);
      throw error;
    },
  );
};
