import { Color, type Shape } from './lib/color';
import data from './lib/data.json';
import legacy from './lib/legacy.cjs';

enum Size {
  Small = 1,
  Big = Small << 4,
}
class Box {
  constructor(
    private readonly shape: Shape,
    public size = Size.Big,
  ) {}
  describe() {
    return `${this.shape.name} ${Color.Red} ${this.size}`;
  }
}
export const said: string = new Box({ name: 'box' }).describe();
export const read = [data.n, legacy.kind, import.meta.url.endsWith('/app.ts'), typeof __filename];
