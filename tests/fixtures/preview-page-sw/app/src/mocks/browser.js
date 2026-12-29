import { http, HttpResponse } from 'msw';
import { setupWorker } from 'msw/browser';

const user = () => HttpResponse.json({ name: 'Ann of msw' });
export const worker = setupWorker(
  http.get('/api/user', user),
  http.get('https://api.example.com/user', user),
);
