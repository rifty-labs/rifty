export enum Step {
  One = 1,
}
export function next<T extends number>(from: T): number {
  return from + Step.One;
}
