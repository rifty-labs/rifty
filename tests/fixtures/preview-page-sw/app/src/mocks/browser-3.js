import { http, HttpResponse } from 'msw-3';
import { setupWorker } from 'msw-3/browser';

const user = () => HttpResponse.json({ name: 'Ann of msw-3' });
export const worker = setupWorker(
  http.get('/api/user', user),
  http.get('https://api.example.com/user', user),
);
