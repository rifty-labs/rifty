// The database of Strapi 5: its tables made from a model, then its queries.
const { Database } = require('@strapi/database');

const db = new Database({
  connection: {
    client: 'sqlite',
    connection: { filename: 'strapi.db' },
    useNullAsDefault: true,
  },
  logger: { info() {}, warn: console.log, error: console.log, debug() {} },
  settings: { forceMigration: true, runMigrations: true, migrations: { dir: 'none' } },
});
// As Strapi itself does.
globalThis.strapi = { db };
const id = { type: 'increments' };
const models = [
  {
    ...{ uid: 'api::article', singularName: 'article', tableName: 'articles' },
    attributes: {
      id,
      title: { type: 'string', column: { unique: true } },
      views: { type: 'integer', default: 0 },
      tags: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::tag',
        inversedBy: 'articles',
      },
    },
  },
  {
    ...{ uid: 'api::tag', singularName: 'tag', tableName: 'tags' },
    attributes: {
      id,
      name: { type: 'string' },
      articles: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::article',
        mappedBy: 'tags',
      },
    },
  },
];
(async () => {
  await db.init({ models });
  await db.schema.sync();
  const [tag, article] = [db.query('api::tag'), db.query('api::article')];
  const { id: news } = await tag.create({ data: { name: 'news' } });
  await article.create({ data: { title: 'one', tags: [news] } });
  await article.createMany({ data: [{ title: 'two', views: 5 }, { title: 'three' }] });
  await article.create({ data: { title: 'one' } }).catch((e) => console.log(e.code));
  await db
    .transaction(async () => {
      await article.delete({ where: { title: 'two' } });
      throw new Error('back');
    })
    .catch((e) => console.log(e.message));
  console.log(await article.findMany({ populate: ['tags'], orderBy: { id: 'asc' } }));
  console.log(await article.count({ where: { tags: { name: 'news' } } }));
  console.log(
    await db
      .getConnection()
      .raw('select name from sqlite_master where type = ? order by name', ['table']),
  );
  await db.destroy();
})();
