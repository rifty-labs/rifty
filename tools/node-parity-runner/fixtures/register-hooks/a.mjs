import './b.mjs';
import c from './c.cjs';
import d from './d.json' with { type: 'json' };
import { named } from './re.cjs';
import { join } from 'path';
export default [c, d, named, typeof join];
