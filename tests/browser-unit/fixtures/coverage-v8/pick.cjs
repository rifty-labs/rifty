class Pair {
  x = 1;
  static s = 2;
  get q() {
    return this?.x ?? Pair.s;
  }
}

module.exports = (v) => {
  switch (v) {
    case 1:
      return v * 2;
    case 2: {
      const y = v;
      return y;
    }
    default:
      return new Pair().q;
  }
};
