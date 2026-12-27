// Each router reads `location.pathname` for itself; an address none knows shows its own 404.
import * as tanstack from '@tanstack/react-router';
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { createApp, h as vue } from 'vue';
import { RouterLink, RouterView, createRouter, createWebHistory } from 'vue-router';
import { word } from './word.js';

const root = (id) => createRoot(document.getElementById(id));
const text = (router, page) => `${router}: ${page}`;

const view = (page) =>
  h('p', null, text('react-router', page), ' ', h(Link, { to: '/about' }, 'about'));
root('react-router').render(
  h(RouterProvider, {
    router: createBrowserRouter([
      { path: '/', element: view('home') },
      { path: '/about', element: view('about') },
      { path: '*', element: view('404') },
    ]),
  }),
);

const page = (name) => ({ render: () => vue('p', text('vue-router', name)) });
createApp({ render: () => [vue(RouterView), vue(RouterLink, { to: '/about' }, () => 'about')] })
  .use(
    createRouter({
      history: createWebHistory(),
      routes: [
        { path: '/', component: page('home') },
        { path: '/about', component: page('about') },
        { path: '/:rest(.*)', component: page('404') },
      ],
    }),
  )
  .mount('#vue-router');

const base = tanstack.createRootRoute({
  component: () =>
    h('p', null, h(tanstack.Outlet), ' ', h(tanstack.Link, { to: '/about' }, 'about')),
  notFoundComponent: () => text('tanstack-router', '404'),
});
const route = (path, name) =>
  tanstack.createRoute({
    getParentRoute: () => base,
    path,
    component: () => text('tanstack-router', name),
  });
root('tanstack-router').render(
  h(tanstack.RouterProvider, {
    router: tanstack.createRouter({
      routeTree: base.addChildren([route('/', 'home'), route('/about', 'about')]),
    }),
  }),
);

const show = (value) => {
  document.title = value;
};
show(word);
import.meta.hot?.accept('./word.js', (next) => show(next.word));
