export enum Kind {
  Circle = 1,
  Square = 2,
}

export class Shape<T> {
  constructor(
    private readonly kind: T,
    public size = 1,
  ) {}
  get(): T | undefined {
    return this.size > 1 ? undefined : this.kind;
  }
}

export async function* sizes(count: number) {
  for (let i = 0; i < count; i++) {
    if (i === 2) return;
    yield await Promise.resolve(i * 2);
  }
}

export const never = (): string => 'never';
