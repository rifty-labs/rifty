import { greet } from './lib/greet';

enum Level {
  Info = 'info',
}

interface User {
  name: string;
}

const own = (stack: string) => stack.replaceAll(`${__dirname}/`, '').split('\n').slice(0, 3);
try {
  greet(undefined as unknown as User);
} catch (error) {
  console.log(Level.Info, own((error as Error).stack!).join('\n'));
}
