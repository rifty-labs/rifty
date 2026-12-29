import { expect, it } from 'vitest';
import { clonesMemory } from './clone-marks.ts';

const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
const { buffer } = memory;

it('finds a memory wherever the clone takes it, and only there', () => {
  let deep: object = { memory };
  for (let i = 0; i < 50; i++) deep = { deep };
  const hidden = Object.defineProperty({ buffer }, 'memory', { value: memory });
  const cycle: unknown[] = [];
  for (let i = 0; i < 2000; i++) cycle.push({ cycle });
  for (const [value, holds] of [
    [memory, true],
    [{ __emnapi__: { type: 'load', payload: { wasmMemory: memory } } }, true],
    [deep, true],
    [new Map([['memory', memory]]), true],
    [new Set([[memory]]), true],
    [new Error('with', { cause: { memory } }), true],
    [hidden, false],
    [{ buffer, view: new Uint8Array(buffer), text: 'memory' }, false],
    [cycle, false],
    [null, false],
  ] as const)
    expect(clonesMemory(value)).toBe(holds);
});
