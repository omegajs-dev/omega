/**
 * A brand's live addresses for one case, answered over real HTTP by a server on
 * this machine, and the `fetch` that reaches them.
 */
const http = require('node:http');

const { routedFetch } = require('./routed-fetch.js');

/** An answer that drops the connection: what a caller sees is fetch's own network error. */
const HANG_UP = { hangUp: true };

/**
 * Start the server, closed when the case ends.
 *
 * @param {import('node:test').TestContext} t - The case's context
 * @param {Object<string, number|object|Function|Array>} answers - Per URL its answer: a status,
 *   `{ status, body }` (a text as it stands, any other body as JSON), `HANG_UP`, a function of the
 *   request that answers one of these, or a list, one per request and the last for good.
 *   Another path on a host named here answers 404, and another host rejects
 * @returns {Promise<typeof fetch & { calls: string[], requests: object[] }>} The fetch. `calls` holds every
 *   URL it was asked for, a refused host's too, in order and spelled as in `answers`; `requests` holds
 *   what reached the server, each a whole `{ url, method, headers, body }`
 */
async function liveSite(t, answers) {
  const calls = [];
  const requests = [];
  const left = new Map(Object.entries(answers).map(([url, answer]) => [new URL(url).href, { url, queue: [answer].flat() }]));
  const spelled = (href) => left.get(href)?.url ?? href;

  const server = http.createServer((request, response) => {
    // routedFetch puts the host asked for first in the path
    const [, host, rest] = request.url.match(/^\/([^/]+)(\/.*)$/);
    const href = `https://${host}${rest}`;
    const known = left.get(href);
    const chunks = [];

    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const asked = { url: spelled(href), method: request.method, headers: request.headers, body: Buffer.concat(chunks).toString() };
      requests.push(asked);

      const answer = known ? (known.queue.length > 1 ? known.queue.shift() : known.queue[0]) : 404;
      const next = typeof answer === 'function' ? await answer(asked) : answer;
      if (next === HANG_UP) {
        request.socket.destroy();
        return;
      }

      const { status, body = '' } = typeof next === 'number' ? { status: next } : next;
      const isText = typeof body === 'string';
      response.writeHead(status, { 'Content-Type': isText ? 'text/html' : 'application/json' });
      response.end(isText ? body : JSON.stringify(body));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const hosts = new Set([...left.keys()].map((href) => new URL(href).host));
  const route = routedFetch(Object.fromEntries([...hosts].map((host) => [host, `${origin}/${host}`])));
  // Recorded before the route, so a host no answer names is in `calls` though it rejects
  const fetch = async (input, init) => {
    calls.push(spelled(new URL(input).href));
    return route(input, init);
  };
  return Object.assign(fetch, { calls, requests });
}

/** A site's fetch as Cloudflare passes its answers on, with the two headers it puts on each. */
const throughCloudflare = (site) => async (...call) => {
  const { body, status, headers } = await site(...call);

  return new Response(body, { status, headers: { ...Object.fromEntries(headers), server: 'cloudflare', 'cf-ray': '8f0a1b2c3d4e5f60-SJC' } });
};

module.exports = { liveSite, throughCloudflare, HANG_UP };
