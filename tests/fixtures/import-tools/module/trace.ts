import { greet } from './lib/greet.ts';

enum Level {
  Info = 'info',
}

interface User {
  name: string;
}

const own = (text: string) => text.replaceAll(`${import.meta.dirname}/`, '').split('\n', 3);
try {
  greet(undefined as unknown as User);
} catch (error) {
  console.log(Level.Info, own((error as Error).stack!).join('\n'));
}
