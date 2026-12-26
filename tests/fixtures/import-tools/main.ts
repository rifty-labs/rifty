import { parseArgs } from 'node:util';
import { read, said } from './app';
import { answer } from './lib/answer';

enum Level {
  Info = 'info',
}
const { values } = parseArgs({ options: { name: { type: 'string' } } });
console.log(
  values.name,
  Level.Info,
  said,
  JSON.stringify(read),
  answer,
  process.execArgv.join(' '),
);
