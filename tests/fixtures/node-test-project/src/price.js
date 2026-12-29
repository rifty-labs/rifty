/** Cents of `lines`, the discount in per cent off. Wrong on purpose: it forgets the quantity. */
function total(lines, discount = 0) {
  const sum = lines.reduce((all, { price }) => all + price, 0);
  return { sum, off: Math.round((sum * discount) / 100) };
}

module.exports = { total };
