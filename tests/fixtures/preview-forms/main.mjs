// A form on `/` in three Express applications, on ports in a row: without helmet, with its defaults, and
// with its referrer policy `same-origin`. Each says which check of the form's sender lets it in.
import express from 'express';
import helmet from 'helmet';

const form = '<form method="post" action="/sign-in"><button>Sign in</button></form>';
const port = Number(process.argv[2]);
const guards = [null, helmet(), helmet({ referrerPolicy: { policy: 'same-origin' } })];
for (const [i, guard] of guards.entries()) {
  const app = express();
  if (guard) app.use(guard);
  app.get('/', (_req, res) => res.send(`<!doctype html><title>shop</title>${form}`));
  app.post('/sign-in', (req, res) => {
    const { origin, host } = req.headers;
    const byOrigin = URL.canParse(origin) && new URL(origin).host === host;
    // As `csrf()` of Hono: either will do.
    const byEither = byOrigin || req.headers['sec-fetch-site'] === 'same-origin';
    const said = `Origin ${byOrigin ? 'passes' : 'refused'}, Origin or Sec-Fetch-Site ${byEither ? 'passes' : 'refused'}`;
    res.status(byOrigin ? 200 : 403).send(`<!doctype html><p>${said}</p>${form}`);
  });
  await new Promise((resolve, reject) => {
    app.listen(port + i, (error) => (error ? reject(error) : resolve()));
  });
}
console.log('up');
