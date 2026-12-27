/**
 * What a preview page runs to see the address it would have on localhost (ADR-0690): takes
 * `<prefix><port>` off its own URL, then tells the Service Worker which navigations of browsing
 * contexts without a client are its own. Without the Navigation API the prefix stays, and routing by
 * the prefixed referrer with it.
 */

import {
  PREVIEW_ADDRESS_TIMING,
  PREVIEW_CHILD_CLAIM,
  PREVIEW_OPENER_ASK,
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  buildPreviewPath,
} from '@riftydev/io/internal/primitives';

/**
 * Self-contained, before any script of the page. The SW marks the documents that take the prefix off:
 * not a tab opened at the prefixed address, its user reloads and copies it. Terse: it goes
 * into every HTML answer.
 *
 * `mine` is evidence, not the referrer alone: host and program can both be at `/`. `seen`, what the
 * page did in the last ten seconds that may open a window: a click, its link's menu or a submit
 * unless the page cancelled it or stayed; `went`, its last navigation to another document; a frame
 * that names the address and is still blank; `left`, a blank frame or window of its own that is
 * leaving: only its `beforeunload` tells. `watch` covers `about:` children too, they have no script
 * of their own; a frame's `load` never reaches the window, so that one is on the document;
 * it wraps the three calls no event tells of (`open`, a click on a detached link, `form.submit`).
 * Only a child at the asker's address is asked to claim itself. A blank one must not be for another's
 * sake: Chromium gives `about:blank` no `controller` (so none asks), and a frame keeps its blank window for
 * the page that comes, which has none either if `navigator.serviceWorker` was read before.
 * Evidence is taken by `attempt`: what we cannot read (a form with a field named `getAttribute`)
 * costs the program nothing.
 *
 * A page that leaves its frame tells its history: "back" from another site finds no page to ask. One
 * whose frame is removed gets no `beforeunload`. A page that loads tells it too: its frame is back.
 */
export function previewAddressClientScript(port: number, previewPrefix?: string): string {
  const own = buildPreviewPath(port, previewPrefix).slice(0, -1);
  return `(() => {
const nav = window.navigation, sw = navigator.serviceWorker;
if (!nav || !sw) return;
const own = ${JSON.stringify(own)}, path = location.pathname;
if ((path + '/').startsWith(own + '/') && performance.getEntriesByType('navigation')[0]?.serverTiming.some((t) => t.name === '${PREVIEW_ADDRESS_TIMING}')) {
const state = nav.currentEntry?.getState();
history.replaceState(history.state, '', location.origin + (path.slice(own.length) || '/') + location.search + location.hash);
if (state !== undefined) nav.updateCurrentEntry({ state });
}
let went, seen = [], left = [];
const watched = new WeakSet();
const bare = (url) => String(url).split('#')[0];
const tell = (type) => sw.controller?.postMessage({ type, entries: nav.entries().map((e) => ({ url: bare(e.url), key: e.key })) });
const attempt = (read) => { try { return read(); } catch {} };
const resolve = (url, node) => attempt(() => bare(new URL(url, node.baseURI)));
const fresh = (it) => Date.now() - it.at < 1e4 && !it.event?.defaultPrevented;
const add = (url, node, event, form) => { seen = seen.filter(fresh).concat({ url: resolve(url, node), event, form, at: Date.now() }); };
const addForm = (form, event) => add(event?.submitter?.getAttribute('formaction') || form.getAttribute('action') || form.ownerDocument.URL, form, event, 1);
const isLink = (node) => node.matches?.('a[href],area[href]');
const isAbout = (win) => attempt(() => win.location.protocol === 'about:');
const isBlank = (win) => attempt(() => !win.closed && win.location.href === 'about:blank');
const children = (win) => Array.from(win).filter(isAbout).flatMap((child) => [child, ...children(child)]);
const leaves = (win) => win.addEventListener('beforeunload', () => { if (isBlank(win)) left.push(win); });
const watch = (win) => {
const doc = win.document;
if (watched.has(doc)) return;
watched.add(doc);
const on = (type, listen, target = win) => target.addEventListener(type, (e) => attempt(() => listen(e)), true);
const click = (e) => { const link = e.composedPath().find(isLink); if (link) add(link.getAttribute('href'), link, e); };
on('click', click);
on('auxclick', click);
on('contextmenu', click);
on('submit', (e) => addForm(e.target, e));
on('load', (e) => { const child = e.target.contentWindow; if (child && isAbout(child)) { watch(child); leaves(child); } }, doc);
on('navigate', (e) => {
const url = bare(e.destination.url);
if (e.destination.sameDocument) seen = seen.filter((it) => it.url !== url);
else went = url;
}, win.navigation);
on('navigateerror', () => { went = 0; }, win.navigation);
const wrap = (owner, name, before) => {
const native = owner[name];
owner[name] = { [name](...args) {
attempt(() => before(this, args[0]));
const made = native.apply(this, args);
if (made) attempt(() => isBlank(made) && leaves(made));
return made;
} }[name];
};
wrap(win, 'open', (_, url) => { if (url) add(url, doc); });
wrap(win.HTMLElement.prototype, 'click', (node) => { if (!node.isConnected && isLink(node)) add(node.href, node); });
wrap(win.HTMLFormElement.prototype, 'submit', (form) => addForm(form));
};
const mine = ({ url, newWindow }) => {
url = bare(url);
if (url === went) { went = 0; return true; }
const did = seen.find((it) => fresh(it) && (it.url === url || it.form && it.url?.split('?')[0] === url.split('?')[0]));
if (did) { did.at = 0; return true; }
left = left.filter(isBlank);
const gone = left.findIndex((win) => (win === win.parent) === newWindow);
if (gone >= 0) return left.splice(gone, 1).length;
if (newWindow) return false;
const holds = (root) => [...root.querySelectorAll('*')].some((node) => {
if (!/^(i?frame|embed|object)$/.test(node.localName)) return node.shadowRoot && holds(node.shadowRoot);
return resolve(node.src || node.data, node) === url && (!node.contentWindow || isBlank(node.contentWindow));
});
return [window, ...children(window)].some((win) => holds(win.document));
};
watch(window);
if (window !== window.parent) {
let leaving;
addEventListener('beforeunload', () => { leaving = 1; });
addEventListener('pagehide', () => { if (leaving) tell('${PREVIEW_PAGE_LEFT}'); });
}
sw.addEventListener('message', (event) => {
const { type, token, nameless, navigation } = event.data ?? {};
if (type !== '${PREVIEW_OPENER_ASK}') return;
event.stopImmediatePropagation();
Promise.all(children(window).filter((child) => attempt(() => bare(child.location.href) === bare(nameless))).map((child) => new Promise((claimed) => {
const { port1, port2 } = new MessageChannel(), worker = child.navigator.serviceWorker.controller;
if (!worker) return claimed();
port1.onmessage = claimed;
worker.postMessage({ type: '${PREVIEW_CHILD_CLAIM}', token }, [port2]);
}))).then(() => event.ports[0].postMessage(!!attempt(() => navigation && mine(navigation))));
});
sw.startMessages();
tell('${PREVIEW_PAGE_LISTENS}');
})();`;
}
