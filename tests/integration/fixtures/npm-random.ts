/** What random npm rows share: the same seed gives the same packages. */

export function random(seed: number) {
  let state = seed * 0x9e3779b1;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let bits = Math.imul(state ^ (state >>> 15), 1 | state);
    bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits;
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (share: number) => next() < share,
    pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!,
  };
}
export type Random = ReturnType<typeof random>;

export const VERSIONS = ['1.0.0', '1.1.0', '2.0.0'];
export const nameOf = (seed: number, at: number) =>
  at % 4 === 3 ? `@s${seed}/p${at}` : `s${seed}-p${at}`;

export const text = (fields: object) => `${JSON.stringify(fields, null, 2)}\n`;
