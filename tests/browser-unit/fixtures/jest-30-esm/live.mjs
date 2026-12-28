import { late } from './late.mjs';

export let count = 0;
export function add() {
  count++;
}
export const waited = late;
