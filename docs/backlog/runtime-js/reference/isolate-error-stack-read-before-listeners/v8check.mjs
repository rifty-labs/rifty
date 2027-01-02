// node v8check.mjs: V8 formats `stack` at its first read; CallSites are reachable only before it.
const sitesOf = (e) => {
  let s;
  const prev = Error.prepareStackTrace;
  Error.prepareStackTrace = (_er, t) => {
    s = t;
    return 'X';
  };
  try {
    void e.stack;
  } finally {
    Error.prepareStackTrace = prev;
  }
  return s?.[0] && `${s[0].getLineNumber()}:${s[0].getColumnNumber()}`;
};
const a = new Error('initial');
a.message = 'updated';
console.log('late read, untouched:', sitesOf(a));
const b = new Error('initial');
void b.stack;
console.log('late read, after guest read:', sitesOf(b));
const c = new Error('initial');
c.message = 'updated';
console.log('default format at first read:', c.stack.split('\n')[0]);
