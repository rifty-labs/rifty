// The generated client over PGlite, which speaks Postgres' protocol on a port of the project.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client.ts';

const db = await PGlite.create();
await db.exec('create table "User" (id serial primary key, email text unique not null)');
await new PGLiteSocketServer({ db, port: 5542, host: '127.0.0.1' }).start();
const connectionString = 'postgresql://postgres:postgres@127.0.0.1:5542/postgres';
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 1 }) });
const data = { email: 'a@b.c' };
console.log(await prisma.user.create({ data }));
await prisma.user.create({ data }).catch((error) => console.log(error.code));
console.log(await prisma.user.findMany({ where: { email: { contains: 'b' } } }));
process.exit();
