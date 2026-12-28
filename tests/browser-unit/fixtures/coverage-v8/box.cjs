function grade(n) {
  let mark = n < 0 ? 'bad' : 'c';
  if (n > 90) mark = 'a';
  else if (n > 50) {
    mark = 'b';
  }
  return mark;
}

class Box {
  #v = 1;
  get v() {
    return this.#v;
  }
  add(n = 1) {
    for (let i = 0; i < n; i++) this.#v++;
    return this;
  }
  never() {
    return 'never';
  }
}

async function safe(f) {
  try {
    return await f();
  } catch (e) {
    return e.message || 'none';
  } finally {
    grade(1);
  }
}

module.exports = { grade, Box, safe };
