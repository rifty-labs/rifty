interface User {
  name: string;
}

/** Says hello. */
export function greet(user: User): string {
  return user.name.toUpperCase();
}
