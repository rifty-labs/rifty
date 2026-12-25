module.exports = {
  sum: (a, b) => a + b,
  later: async () => 'real',
  broken: (o) => o.missing.value,
};
