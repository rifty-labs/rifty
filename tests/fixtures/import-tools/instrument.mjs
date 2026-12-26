import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: 'https://key@example.invalid/1',
  tracesSampleRate: 1,
  transport: () => ({ send: async () => ({}), flush: async () => true }),
});
