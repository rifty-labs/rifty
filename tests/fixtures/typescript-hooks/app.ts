import { size } from './part';

enum Kind {
  Hook = 'lowered by the hook',
}
const show = (kind: Kind, n: number): void => console.log(kind, n, __filename.split('/').pop());
show(Kind.Hook, size);
