/**
 * What a preview page runs to see the address it would have on localhost (ADR-0690): takes
 * `<prefix><port>` off its own URL, then tells the Service Worker which navigations of browsing
 * contexts without a client are its own. Without the Navigation API the prefix stays, and routing by
 * the prefixed referrer with it.
 */

import {
  PREVIEW_ADDRESS_TIMING,
  PREVIEW_CHILD_CLAIM,
  PREVIEW_DOWNLOAD_MARK,
  PREVIEW_LOCALHOST_MARK,
  PREVIEW_OPENER_ASK,
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  PREVIEW_RETURN_ASK,
  buildPreviewPath,
  loopbackHost,
} from '@riftydev/io/internal/primitives';

/** A server's head comes within five minutes (ADR-0688); a frame gone before it ends its download. */
const DOWNLOAD_HEAD_MS = 6 * 60_000;

/**
 * Self-contained, before any script of the page. The SW marks the documents that take the prefix off:
 * not a tab opened at the prefixed address, its user reloads and copies it. Terse: it goes
 * into every page.
 *
 * `mine` is evidence, not the referrer alone: host and program can both be at `/`. `seen`, what the page did in the
 * last ten seconds that may open a window: a click, its link's menu or a submit unless the page cancelled it or
 * stayed. Its address is the one before the page's handlers, after them or now: they may change it, and a pager's link
 * names the next page soon after. `went`, the last navigation to another document of its own window and of each blank
 * one that tells it; a frame that names the address and is still blank, or left its blank window for it; `left`, any
 * other frame or window of its own it made blank, written into or not, that is leaving: it has no `currentEntry`, so
 * no `navigate`, and its `beforeunload` tells no address: it is asked last, counts while the document is still there,
 * and ten seconds at most (`mailto:` asks nobody, nor a window the user stays in). One leaving is one answer: an
 * address with a target spends that window's. `watch` covers `about:` children and blank windows too, they have no
 * script of their own; a frame's `load` never reaches the window, so that one is on the document; it wraps the three
 * calls no event tells of (`open`, a click on a detached link, `form.submit`), and those that take every listener off
 * the document (`document.write`). The first page of a blank window gets the same `Window`: what `watch` put there
 * ends with its document, and `pagehide` puts back the functions that were there before: our script may not run in
 * that page. Strict: a bare `open()` of that window has no `this`, and must not get ours. Only a child at the asker's
 * address is asked to claim itself. A blank one must not be for another's sake: Chromium gives `about:blank` no
 * `controller` (so none asks), and a frame keeps its blank window for the page that comes, which has none either if
 * `navigator.serviceWorker` was read before. Evidence is taken by `attempt`: what we cannot read (a form with a field
 * named `ownerDocument`) is no evidence, and no error in the program. The clock is taken before the program may put a
 * fake one in its place. `object` and `embed` are not looked at: their requests go past the Service Worker (Fetch
 * standard).
 *
 * `hide`: the page has no `navigator.serviceWorker`, as in a browser without service workers. There is one per scope,
 * the preview's: `register()` would fail or hand the page that one, `unregister()` take the preview away. First of all,
 * without the Navigation API too. A blank child has none either, and is asked by our getter. Chromium keeps some of
 * those windows for the page that comes (one opened at an address, a frame at `javascript:void(0)`): its script has
 * the getter `lent` by a blank frame, there for that alone.
 *
 * `mine`: an `https:` address of its own port goes by the SW, which asks whether the server has TLS; on a site with
 * TLS it may be the site's scheme.
 *
 * `download`: the browser shows the SW no request of a link with `download`, but `navigate` tells of
 * it. A hidden frame asks instead (`preview-download.ts` of the SW), in the host's page: the program
 * neither sees it nor forbids it by a CSP, and may leave: then the next download removes the frame, as
 * Chromium runs no timer a page that is gone has set, on the host's window neither. `navigateerror`
 * comes when every listener of the program has had its chance to cancel; ours is not the program's to
 * see. One that comes while they still run is of a navigation the program starts: that ends the download.
 *
 * `go`, the same way: a navigation to `http://localhost:<port>` is one to the preview of that port. Its own
 * port is this page's origin; of another one the SW tells (`preview-redirect.ts`). A window opened there,
 * `target="_top"` and the first address of a frame are no navigations of this page. The program hears one
 * `navigate` of the two: to its own port the second, of its own origin, which its router may take over; to another
 * the first. `from`, the link or form that started it, maybe in another window (`sourceOf`): it goes from there, or
 * the server reads another page in `Referer`. `how`, its attributes, and `data`, what it sends, are taken at the first
 * `formdata` once the handlers of `submit` are done: they set both, a caller of `submit()` may put them back. As
 * `navigate` comes, a task later, Chromium collects the form again and names UTF-8 in `_charset_`: not what it sends.
 * Of several submits at once it sends the last to collect. A form has one attempt that waits for its data, and those
 * whose handlers still run; one cancelled, or an event of the program, gets none (`sends`), one that has it is sent,
 * cancelled later or not. Ours goes without fields, they would hide its methods, and gets that data at its own
 * `formdata`, which the program does not hear. `onnavigate` that returns false has no other trace on an event already
 * cancelled. The address the page is at replaces its entry: `navigate` says `push` of it, as the program named another
 * origin.
 *
 * Two ports of a project share the frame's history, and no address says which entry is whose: a page names
 * its own ones as it starts and leaves, and where it goes when it goes back (`returns`).
 *
 * A page that leaves its frame tells its history: "back" from another site finds no page to ask. One
 * whose frame is removed gets no `beforeunload`. A page that loads tells it too: its frame is back.
 */
export function previewAddressClientScript(port: number, previewPrefix?: string): string {
  const own = buildPreviewPath(port, previewPrefix).slice(0, -1);
  return `(() => {
'use strict';
const hide = (win) => {
const owner = win.Navigator.prototype, was = Object.getOwnPropertyDescriptor(owner, 'serviceWorker');
delete owner.serviceWorker;
return was;
};
const sources = Symbol.for('rifty.preview.source');
const lent = () => {
const frame = document.createElement('iframe');
document.documentElement.append(frame);
const { get } = hide(frame.contentWindow) ?? {};
frame.remove();
return get;
};
const nav = window.navigation;
if (!nav) return void hide(window);
if (window[sources]) return;
const container = hide(window)?.get ?? lent();
if (!container) return;
const containerOf = (win) => container.call(win.navigator), sw = containerOf(window);
const own = ${JSON.stringify(own)}, path = location.pathname;
if ((path + '/').startsWith(own + '/') && performance.getEntriesByType('navigation')[0]?.serverTiming.some((t) => t.name === '${PREVIEW_ADDRESS_TIMING}')) {
const state = nav.currentEntry?.getState();
history.replaceState(history.state, '', location.origin + (path.slice(own.length) || '/') + location.search + location.hash);
if (state !== undefined) nav.updateCurrentEntry({ state });
}
const now = Date.now, later = setTimeout, loopback = new RegExp(${JSON.stringify(loopbackHost.source)}, 'i');
let returns, stopped, going, sending, went = [], seen = [], left = [];
const watched = new WeakSet();
const bare = (url) => String(url).split('#')[0];
const tell = (type) => sw.controller?.postMessage({ type, entries: nav.entries().map((e) => ({ url: bare(e.url), key: e.key, own: e.sameDocument })) });
const attempt = (read) => { try { return read(); } catch {} };
const resolve = (url, node) => attempt(() => bare(new URL(url, node.baseURI)));
const fresh = (it) => now() - it.at < 1e4 && (it.data || !it.event?.defaultPrevented);
const waits = (it) => fresh(it) && attempt(() => !it.win.closed && it.win.document === it.doc);
const told = (it) => [it.first, it.then ?? it.first, it.read()];
const known = (it) => told(it).map(({ url }) => url);
const add = (to, doc, by, event, form, name) => {
const read = () => ({ url: attempt(to), name: by ? (attribute(by, 'formtarget') ?? attribute(form ?? by, 'target')) || attribute(doc.querySelector('base[target]'), 'target') : name });
const it = { read, win: doc.defaultView, by, event, form, go, first: read(), at: now() };
later(() => { it.then = read(); });
seen = seen.filter(fresh).concat(it);
};
const attribute = (node, name) => node ? Element.prototype.getAttribute.call(node, name) : null;
const addLink = (link, event) => add(() => resolve(attribute(link, 'href'), link), link.ownerDocument, link, event);
const addForm = (form, event) => {
for (const it of seen) if (it.form === form && !it.event?.eventPhase) it.data ??= 0;
const by = event?.submitter ?? form, says = (name) => attribute(by, 'form' + name) ?? attribute(form, name);
add(() => /^dialog$/i.test(says('method')) ? undefined : resolve(says('action') || form.ownerDocument.URL, form), form.ownerDocument, by, event, form);
};
const sends = ({ data, event }) => data || !event || (event.isTrusted && !event.eventPhase && !event.defaultPrevented);
const leads = (it, url) => known(it).some((to) => to === url || it.form && to?.split('?')[0] === url.split('?')[0]);
const howOf = (by, form) => form ? [['enctype', attribute(by, 'formenctype') ?? attribute(form, 'enctype')], ['accept-charset', attribute(form, 'accept-charset')], ['target', attribute(by, 'formtarget') ?? attribute(form, 'target')], ['rel', attribute(form, 'rel')]] : ['target', 'rel', 'referrerpolicy'].map((name) => [name, attribute(by, name)]);
const isLink = (node) => node.matches?.('a[href],area[href]');
const isAbout = (win) => attempt(() => win.location.protocol === 'about:');
const isBlank = (win) => attempt(() => !win.closed && win.location.href === 'about:blank');
const children = (win) => Array.from(win).filter(isAbout).flatMap((child) => [child, ...children(child)]);
const highest = () => {
let host = window;
while (host !== host.parent && attempt(() => host.parent.document)) host = host.parent;
return host;
};
const tree = (win) => attempt(() => [win, ...Array.from(win).flatMap(tree)]) ?? [];
Object.defineProperty(window, sources, { value: (url, post) => seen.filter((it) => leads(it, url) && (!post || sends(it))).pop() });
const sourceOf = (url, post) => [...tree(highest()), window.opener].map((win) => attempt(() => win[sources](url, post))).filter(Boolean).sort((a, b) => a.at - b.at).pop();
const save = ({ url, name }) => {
const host = highest();
const old = () => { for (const frame of host.document.querySelectorAll('iframe[data-rifty-download]')) if (now() - frame.dataset.riftyDownload >= ${DOWNLOAD_HEAD_MS}) frame.remove(); };
const frame = host.document.createElement('iframe'), mark = '${PREVIEW_DOWNLOAD_MARK}';
const prefix = own.replace(/\\d+$/, '');
let path = url.slice(location.origin.length);
if (!path.startsWith(prefix) || !/^\\d+([/?]|$)/.test(path.slice(prefix.length))) path = own + path;
frame.style.display = 'none';
frame.referrerPolicy = 'no-referrer';
frame.dataset.riftyDownload = now();
frame.src = location.origin + (name ? own + '/' + encodeURIComponent(name.replace(/\\p{Surrogate}/gu, '\\ufffd')) + mark + path : path + mark);
old();
host.document.documentElement.append(frame);
later(old, ${DOWNLOAD_HEAD_MS});
};
const base = location.origin + ((location.pathname + '/').startsWith(own + '/') ? own : '');
const marked = location.origin + own + '/${PREVIEW_LOCALHOST_MARK}';
const { submit: submitForm, click: clickLink } = HTMLFormElement.prototype;
const make = (doc, name, attributes) => {
const node = doc.createElement(name);
for (const [name, value] of attributes) if (value !== null) node.setAttribute(name, value);
return node;
};
const go = (win, url, e, from) => {
const { navigationType: history, info, destination } = e, doc = (from?.win ?? win).document, how = from?.how ?? howOf(from?.by, from?.form);
const formData = e.formData && (from?.data ?? e.formData);
if (!formData) {
const link = make(doc, 'a', [['href', url], ...how]);
if (from && history === 'push' && (from.win !== win || link.relList.contains('noreferrer') || link.referrerPolicy)) return clickLink.call(link);
const { committed } = win.navigation.navigate(url, { history: url === win.location.href ? 'auto' : history, info, state: destination.getState() });
committed.catch(() => {});
return;
}
const form = make(doc, 'form', [['method', 'post'], ['action', url], ...how]), root = doc.documentElement;
sending = { form, formData };
root.append(form);
submitForm.call(form);
root.removeChild(form);
};
const watch = (win) => {
const doc = win.document;
if (watched.has(doc)) return;
watched.add(doc);
const here = (act) => { if (doc.defaultView) attempt(act); };
const all = [];
const on = (type, listen, target = win) => { all.push([target, type, (e) => here(() => listen(e))]); };
const others = (it) => it.win !== win && !it.win.closed;
const listenAll = () => { for (const [target, type, hear] of all) target.addEventListener(type, hear, true); };
const click = (e) => { const link = e.composedPath().find(isLink); if (link) addLink(link, e); };
on('click', click);
on('auxclick', click);
on('contextmenu', click);
on('submit', (e) => addForm(e.target, e));
on('formdata', (e) => {
if (e.target !== sending?.form) {
const it = seen.filter((it) => it.form === e.target && it.data === undefined && sends(it)).pop();
if (!it) return;
it.data = e.formData;
it.how = howOf(it.by, it.form);
seen = seen.filter((other) => other !== it).concat(it);
return;
}
e.stopImmediatePropagation();
for (const [name, value] of sending.formData) e.formData.append(name, value);
});
on('load', (e) => { const child = e.target.contentWindow; if (child && isAbout(child)) { watch(child); hide(child); } }, doc);
if (win !== window) on('beforeunload', () => { if (!win.navigation?.currentEntry) left = left.filter(waits).concat({ win, doc, at: now() }); });
on('navigate', (e) => {
const { destination } = e, to = new URL(destination.url);
const local = to.origin !== location.origin && /^https?:$/.test(to.protocol) && loopback.test(to.hostname);
const mine = local && (to.protocol === 'http:' || location.protocol === 'https:') && +(to.port || (to.protocol > 'http:' ? 443 : 80)) === ${port}, by = e.sourceElement, found = local ? sourceOf(bare(to), e.formData) : undefined;
const from = !by || found?.by === by ? found : { by, form: e.formData && (Element.prototype.matches.call(by, 'form') ? by : by.form), win, go };
if (mine) to.href = base + to.href.slice(to.href.indexOf('/', 8));
const name = e.downloadRequest ?? (mine ? attribute(from?.by, 'download') : null), saves = name !== null;
const url = bare(to), here = url.startsWith(location.origin + '/');
if (going?.url === destination.url) {
for (const name of ['sourceElement', 'userInitiated']) if (name in e) Object.defineProperty(e, name, { value: going.e[name] });
going = 0;
}
if (saves || destination.sameDocument) seen = seen.filter((it) => !known(it).includes(url));
else went = went.filter(others).concat({ url, win });
if (win === window) returns = destination.key;
if (url.startsWith(marked)) return e.stopImmediatePropagation();
if (!e.cancelable || !(local || (saves && here))) return;
e.preventDefault();
if (here && !saves) e.stopImmediatePropagation();
const it = stopped = { e, act: () => {
if (saves && here) return save({ url, name });
going = { url: here ? to.href : marked + encodeURIComponent(to), e };
(from?.go ?? go)(win, going.url, e, from);
} };
const off = () => { it.off = 1; };
Object.defineProperties(e, { defaultPrevented: { get: () => !!it.off }, returnValue: { get: () => !it.off, set: (value) => value || off() }, preventDefault: { value: off } });
const { onnavigate } = win.navigation;
if (onnavigate) win.navigation.onnavigate = function (e) {
this.onnavigate = onnavigate;
if (onnavigate.call(this, e) === false) off();
};
}, win.navigation);
on('navigateerror', (e) => {
const it = stopped;
stopped = 0;
went = went.filter(others);
if (!it || it.off || (it.e.eventPhase && (it.off = 1))) return;
e.stopImmediatePropagation();
it.act();
}, win.navigation);
const wrap = (owner, name, before, after) => {
const was = Object.getOwnPropertyDescriptor(owner, name), native = owner[name];
const ours = { [name](...args) {
here(() => before?.(this, ...args));
const made = native.apply(this, args);
here(() => after?.(made));
return made;
} }[name];
attempt(() => { owner[name] = ours; });
if (win !== window) on('pagehide', (e) => { if (!e.persisted && owner[name] === ours) Object.defineProperty(owner, name, was); });
};
wrap(win, 'open', (_, url, name) => { if (url) { const to = resolve(url, doc); add(() => to, doc, 0, 0, 0, typeof name === 'number' ? '' + name : name); } }, (made) => { if (isBlank(made)) { watch(made); hide(made); } });
wrap(win.HTMLElement.prototype, 'click', (node) => { if (!node.isConnected && isLink(node)) addLink(node); });
wrap(win.HTMLFormElement.prototype, 'submit', (form) => addForm(form));
for (const name of ['open', 'write', 'writeln']) wrap(win.Document.prototype, name, null, listenAll);
listenAll();
};
const mine = ({ url, newWindow }) => {
url = bare(url);
const take = (at, list = left) => at >= 0 && !!list.splice(at, 1);
if (take(went.findIndex((it) => it.url === url), went)) return true;
const did = seen.find((it) => fresh(it) && leads(it, url));
if (did) { did.at = 0; take(left.findIndex(({ win }) => win === did.win || told(did).some(({ name }) => name && attempt(() => win.name) === name))); return true; }
const names = (node) => { const to = node.getAttribute('src')?.trim(); return to && resolve(to, node) === url; };
const holds = (root) => [...root.querySelectorAll('*')].some((node) => {
if (!/^i?frame$/.test(node.localName)) return node.shadowRoot && holds(node.shadowRoot);
return names(node) && (!node.contentWindow || isBlank(node.contentWindow));
});
left = left.filter(waits);
if (!newWindow && (take(left.findIndex(({ win }) => attempt(() => names(win.frameElement)))) || attempt(() => [window, ...children(window)].some((win) => holds(win.document))))) return true;
return take(left.findIndex(({ win }) => (win === win.parent) === newWindow));
};
watch(window);
if (window !== window.parent) {
let leaving;
addEventListener('beforeunload', () => { leaving = 1; });
addEventListener('pagehide', () => { if (leaving) tell('${PREVIEW_PAGE_LEFT}'); });
}
sw.addEventListener('message', (event) => {
const { type, token, nameless, navigation, at } = event.data ?? {};
if (type === '${PREVIEW_RETURN_ASK}') { event.stopImmediatePropagation(); event.ports[0].postMessage(returns); }
if (type !== '${PREVIEW_OPENER_ASK}') return;
event.stopImmediatePropagation();
Promise.all(children(window).filter((child) => attempt(() => bare(child.location.href) === bare(nameless))).map((child) => new Promise((claimed) => {
const { port1, port2 } = new MessageChannel(), worker = containerOf(child).controller;
if (!worker) return claimed();
port1.onmessage = claimed;
worker.postMessage({ type: '${PREVIEW_CHILD_CLAIM}', token }, [port2]);
}))).then(() => event.ports[0].postMessage(!!attempt(() => at ? at === bare(location.href) : navigation ? mine(navigation) : bare(nameless) in window.__riftyBlobWorkers)));
});
sw.startMessages();
tell('${PREVIEW_PAGE_LISTENS}');
})();`;
}
