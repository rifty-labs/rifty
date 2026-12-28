function grade(n) {
  if (n > 90) return 'a';
  else if (n > 50) {
    return 'b';
  }
  return n < 0 ? 'bad' : 'c';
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
