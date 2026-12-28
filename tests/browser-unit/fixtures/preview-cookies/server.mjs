// Logins as programs do them: express-session with passport, Koa's signed cookies, an OAuth-like redirect, Auth.js, socket.io.
import { createServer, get } from 'node:http';
import { ExpressAuth, getSession } from '@auth/express';
import Credentials from '@auth/express/providers/credentials';
import express from 'express';
import session from 'express-session';
import Koa from 'koa';
import passport from 'passport';
import { Strategy } from 'passport-local';
import { Server } from 'socket.io';

const PORT = Number(process.argv[2]);
/** Where the "identity provider" is: another port of the project, if it has one. */
const IDP = Number(process.argv[3] ?? PORT);
const app = express();

// What a browser asks of an answer from another port.
app.use((request, response, next) => {
  response.set('access-control-allow-origin', request.headers.origin ?? '*');
  response.set('access-control-allow-credentials', 'true');
  next();
});

const seen = {};
const echo = (request, response) => response.type('text').send(request.headers.cookie ?? '-');
app.get('/echo', echo);
app.get('/deep/echo', echo);
app.get('/deep/page', (_request, response) => response.send('<!doctype html><h1>deep</h1>'));
app.get('/seen', (_request, response) => response.json(seen));
app.get('/seen/:by', (request, response) => {
  seen[request.params.by] = request.headers.cookie ?? '-';
  if (request.params.by === 'events') response.type('text/event-stream').send('data: 1\n\n');
  else response.status(204).end();
});
app.get('/set', (request, response) => {
  response.set('set-cookie', [request.query.line].flat()).type('text').send('set');
});
app.get('/inside', async (_request, response) => {
  const own = `http://localhost:${PORT}`;
  const text = async (path) => (await fetch(own + path)).text();
  const answered = (await fetch(`${own}/set?line=inside%3D1&line=b%3D2`)).headers.getSetCookie();
  const byHttp = await new Promise((resolve) =>
    get(`${own}/set?line=inside%3D1&line=b%3D2`, (answer) => {
      answer.resume();
      resolve(answer.headers['set-cookie']);
    }),
  );
  response.json({ answered, byHttp, then: await text('/echo') });
});

const cookies = session({ secret: 'a', resave: false, saveUninitialized: false });
app.use(cookies, express.urlencoded({ extended: false }));
passport.use(
  new Strategy({ passwordField: 'user', usernameField: 'user' }, (user, _, done) =>
    done(null, user),
  ),
);
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));
app.use(passport.session());

app.post('/login', passport.authenticate('local', { successRedirect: '/' }));
app.post('/logout', (request, response, next) =>
  request.logout((error) =>
    error ? next(error) : response.clearCookie('connect.sid').redirect('/'),
  ),
);
app.get('/oauth', (_request, response) =>
  response
    .cookie('state', 'xyz', { httpOnly: true, sameSite: 'lax', maxAge: 60_000 })
    .redirect(`http://localhost:${IDP}/authorize?state=xyz&back=http://localhost:${PORT}/callback`),
);
app.get('/authorize', ({ query }, response) =>
  response.redirect(`${query.back}?code=1&state=${query.state}`),
);
app.get('/callback', (request, response, next) => {
  const state = /state=(\w+)/.exec(request.headers.cookie ?? '')?.[1];
  if (state !== request.query.state) return response.status(400).send('<h1>wrong state</h1>');
  request.login('oauth', (error) => (error ? next(error) : response.redirect('/')));
});

const koa = new Koa({ keys: ['a', 'b'] });
koa.use((context) => {
  if (context.path === '/login') {
    context.cookies.set('user', 'kim', { signed: true });
    return context.redirect('/koa/');
  }
  context.type = 'html';
  context.body = `<h1>Koa ${context.cookies.get('user', { signed: true }) ?? 'nobody'}</h1>`;
});
app.use('/koa', koa.callback());

const auth = {
  trustHost: true,
  secret: 'b'.repeat(32),
  providers: [
    Credentials({ credentials: { user: {} }, authorize: ({ user }) => ({ name: user }) }),
  ],
};
app.set('trust proxy', true);
// It reads its base path from `params[0]`.
app.use(/^\/auth\/(.*)/, ExpressAuth(auth));
app.get('/me', async (request, response) => {
  const name = (await getSession(request, auth))?.user?.name;
  response.send(`<h1>Auth.js ${name ?? 'nobody'}</h1>`);
});

app.get('/', (request, response) =>
  response.send(`<!doctype html><script src="/socket.io/socket.io.js"></script>
<h1>user ${request.user ?? 'nobody'}</h1>
<form id="login" method="post" action="/login"><input name="user" value="ann"></form>
<form id="logout" method="post" action="/logout"></form>`),
);

const server = createServer(app);
const io = new Server(server);
io.engine.use(cookies);
io.on('connection', (socket) =>
  socket.emit('user', socket.request.session.passport?.user ?? 'nobody'),
);
server.listen(PORT, () => console.log(`listening ${PORT}`));
