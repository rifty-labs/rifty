import './b.mjs';
import { join } from 'node:path';
import c from './c.cjs';
import d from './d.json' with { type: 'json' };
import { named } from './re.cjs';
export default [c, d, named, typeof join];
