import { Kind } from './shapes.ts';

export function label(kind, { short = false } = {}) {
  const name = kind === Kind.Circle ? 'circle' : 'square';
  return short ? name[0] : (name ?? 'none');
}
