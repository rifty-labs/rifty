import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { users } from './schema.mts';

const db = drizzle(new Database('drizzle.db'));
migrate(db, { migrationsFolder: './drizzle' });
const there = db.select().from(users).all().length;
console.log(
  db
    .insert(users)
    .values({ name: `a${there}`, age: 3 })
    .returning()
    .all(),
);
try {
  db.insert(users)
    .values({ name: `a${there}`, age: 3 })
    .run();
} catch (error) {
  console.log((error as { code: string }).code);
}
try {
  db.transaction((tx) => {
    tx.insert(users).values({ name: 'z', age: 1 }).run();
    throw new Error('back');
  });
} catch (error) {
  console.log((error as Error).message);
}
db.update(users).set({ age: 9 }).where(eq(users.name, 'a0')).run();
console.log(db.select().from(users).all());
