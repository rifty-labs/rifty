// The client of Prisma 6 over PGlite: the one with an adapter, then the default one.
const { PrismaPg } = require('@prisma/adapter-pg');

(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const db = await PGlite.create();
  await db.exec('create table "User" (id serial primary key, email text unique not null)');
  await new PGLiteSocketServer({ db, port: 5542, host: '127.0.0.1' }).start();
  const connectionString = 'postgresql://postgres:postgres@127.0.0.1:5542/postgres';
  const { PrismaClient } = require('./client');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 1 }) });
  const data = { email: 'a@b.c' };
  console.log(await prisma.user.create({ data }));
  await prisma.user.create({ data }).catch((error) => console.log(error.code));
  console.log(await prisma.user.findMany());
  const native = new (require('./default').PrismaClient)();
  await native.user.findMany().catch((error) => console.log(/engineType = "\w+"/.exec(error)?.[0]));
  process.exit();
})();
