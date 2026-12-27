export const sum = (a, b) => a + b;
export const unused = (a) => {
  if (a) return 1;
  return 2;
};
export const broken = (o) => o.missing.value;
