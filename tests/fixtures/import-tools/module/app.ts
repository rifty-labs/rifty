import { greet } from './lib/greet.ts';

interface User {
  name: string;
}

enum Level {
  Info = 'info',
}

const user = undefined as unknown as User;
console.log(Level.Info);
greet(user);
