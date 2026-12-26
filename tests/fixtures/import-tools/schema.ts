import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { Color } from './lib/color';

export const boxes = sqliteTable('boxes', {
  id: integer().primaryKey(),
  color: text().default(Color.Red),
});
