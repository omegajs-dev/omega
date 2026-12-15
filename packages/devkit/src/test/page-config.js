/**
 * The client config of a page under test: every service that starts requests or
 * timers of its own is off, so a page asks only for what its case is about. A
 * case spreads it and names what it needs: `{ ...PAGE_CONFIG, environment: 'production' }`.
 */
const PAGE_CONFIG = {
  environment: 'testing',
  brand: { id: 'test' },
  firebase: { app: { enabled: false } },
  sentry: { enabled: false },
  serviceWorker: { enabled: false },
  refreshNewVersion: { enabled: false },
  pushNotifications: { enabled: false },
};

module.exports = { PAGE_CONFIG };
