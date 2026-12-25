// A custom section to append to a wasm module: `rifty:lib`, the JS that drives it (ADR-0630, ADR-0680).
const leb = (value) => {
  const bytes = [];
  let rest = value;
  do {
    bytes.push((rest & 0x7f) | (rest > 0x7f ? 0x80 : 0));
    rest >>>= 7;
  } while (rest > 0);
  return Buffer.from(bytes);
};
export const customSection = (name, body) => {
  const payload = Buffer.concat([leb(name.length), Buffer.from(name), body]);
  return Buffer.concat([Buffer.from([0]), leb(payload.length), payload]);
};
