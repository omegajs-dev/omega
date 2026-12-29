/**
 * One trace whose addresses each carry something private behind the question mark, and what may
 * leave of it. Every host's SDK asks `beforeSendTransaction` last, so each entry's suite reads it here.
 */
const PAGE = 'https://brand.test/signin?authPrivateKey=the-key';
const CALL = 'https://api.brand.test/omega/user?email=ada@brand.test';

const TRACE = {
  type: 'transaction',
  transaction: '/signin',
  request: { url: PAGE, headers: { Referer: PAGE } },
  contexts: { trace: { op: 'pageload', data: { 'sentry.source': 'url', url: PAGE } } },
  spans: [{ op: 'http.client', description: `GET ${CALL}`, data: { 'http.method': 'GET', url: CALL, 'http.query': '?email=ada@brand.test' } }],
  breadcrumbs: [{ category: 'navigation', data: { from: '/signin?authPrivateKey=the-key', to: '/signin#authToken=the-key' } }],
};

const CUT_TRACE = {
  transaction: '/signin',
  request: { url: 'https://brand.test/signin', headers: { Referer: 'https://brand.test/signin' } },
  trace: { op: 'pageload', data: { 'sentry.source': 'url', url: 'https://brand.test/signin' } },
  spans: [{ op: 'http.client', description: 'GET https://api.brand.test/omega/user', data: { 'http.method': 'GET', url: 'https://api.brand.test/omega/user', 'http.query': '' } }],
  breadcrumbs: [{ category: 'navigation', data: { from: '/signin', to: '/signin' } }],
};

/**
 * What an SDK started with <options> sends of that trace, as `CUT_TRACE` spells it.
 * @param {{beforeSendTransaction?: Function}} options - Its init options; with no such word it sends a trace as it is.
 */
function sentTrace({ beforeSendTransaction = (event) => event }) {
  const { transaction, request, contexts, spans, breadcrumbs } = beforeSendTransaction(structuredClone(TRACE), {});
  return { transaction, request, trace: contexts.trace, spans, breadcrumbs };
}

module.exports = { CUT_TRACE, sentTrace };
