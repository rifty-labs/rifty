import { add } from '@lib/add';
import old from './lib/old.cjs';

console.log('aliased', add(1, 2), JSON.stringify(old), typeof require);
