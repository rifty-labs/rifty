import { primordials } from '../primordials/node-primordials.ts';
import { CODE_POINT_WIDTH_RUNS } from './generated/string-width.js';

/** [start, width] pairs, ascending. */
const runs = /* @__PURE__ */ (() => {
  const out = primordials.ArrayPrototypeSlice(CODE_POINT_WIDTH_RUNS as number[]) as number[];
  for (let i = 2; i < out.length; i += 2) (out[i] as number) += out[i - 2] as number;
  return out;
})();

/** ICU's column width of one code point (Node v24.16.0's answer, generated). */
function codePointWidth(cp: number): number {
  let lo = 0;
  let hi = runs.length / 2 - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((runs[mid * 2] as number) <= cp) lo = mid;
    else hi = mid - 1;
  }
  return runs[lo * 2 + 1] as number;
}

/** `internalBinding('icu').getStringWidth(str)` with Node's defaults: the sum over code points. */
export function icuStringWidth(str: string): number {
  let width = 0;
  for (let i = 0; i < str.length; i++) {
    const cp = primordials.StringPrototypeCodePointAt(str, i) as number;
    if (cp > 0xffff) i++;
    width += codePointWidth(cp);
  }
  return width;
}
