import { basename } from 'node:path';
import { size } from './part';

console.log('lowered by the hook', size, basename(__filename), require.main === module);
