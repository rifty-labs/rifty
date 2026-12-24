import type { ParityCase } from '../../src/types.ts';
import { globRandomProgram } from './glob-programs.ts';

/** `fs.globSync` and `fs.promises.glob` on random trees and patterns: names, entries and order as Node. */
const c: ParityCase = { code: globRandomProgram(1, 5, 72) };

export default c;
