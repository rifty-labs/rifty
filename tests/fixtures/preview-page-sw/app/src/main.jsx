// https://mswjs.io/docs/integrations/browser, by the version the address names.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

async function enableMocking() {
  const { worker } =
    location.search === '?msw-3'
      ? await import('./mocks/browser-3')
      : await import('./mocks/browser');
  return worker.start();
}

const name = (user) => user.name;
const byXhr = (url) =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', url);
    request.responseType = 'json';
    request.onload = () => resolve(name(request.response));
    request.onerror = reject;
    request.send();
  });
const asks = {
  own: () =>
    fetch('/api/user')
      .then((r) => r.json())
      .then(name),
  other: () =>
    fetch('https://api.example.com/user')
      .then((r) => r.json())
      .then(name),
  'own, XHR': () => byXhr('/api/user'),
  'other, XHR': () => byXhr('https://api.example.com/user'),
  'not mocked': () =>
    fetch('/user.json')
      .then((r) => r.json())
      .then(name),
};

function App() {
  const [users, setUsers] = useState({});
  useEffect(() => {
    for (const [key, ask] of Object.entries(asks))
      ask()
        .then(String, String)
        .then((user) => setUsers((all) => ({ ...all, [key]: user })));
  }, []);
  return Object.keys(asks).map((key) => <p key={key}>{`${key}: ${users[key]}`}</p>);
}

enableMocking().then(() => createRoot(document.getElementById('root')).render(<App />));
