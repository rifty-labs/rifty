import { registerSW } from 'virtual:pwa-register';
const say = (text) => document.querySelector('pre').append(`${text}\n`);
registerSW({
  onRegisteredSW: (url) => say(`registered ${url}`),
  onRegisterError: (error) => say(error),
  onOfflineReady: () => say('offline ready'),
});
// It loads its Workbox part first, and registers behind it.
setTimeout(() => say('five seconds later'), 5_000);
