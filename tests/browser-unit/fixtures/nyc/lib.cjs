exports.f = (x) => {
  if (x > 1) return 'big';
  return x ? 'one' : 'none';
};
exports.never = () => 1;
