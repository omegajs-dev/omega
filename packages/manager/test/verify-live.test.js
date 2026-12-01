/**
 * Live-verification tests — every check runs against INJECTED transports
 * (a fake fetch, a fake DNS resolver); no test ever touches the network.
 * The gating path proves a demo-only brand never even calls a transport.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { resolveVerifySurface, checkSite, checkDomain, checkCloudflare, runVerifyLegs } = require('../src/lib/verify-live.js');

const HTML = `<!doctype html><html><head><title>OMEGA Playground</title></head><body>${'x'.repeat(600)}</body></html>`;

/** Fake fetch returning one canned response; records the URLs it saw. */
function fakeFetch({ status = 200, headers = { 'content-type': 'text/html; charset=utf-8' }, body = HTML, throws = null } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (throws) throw new Error(throws);
    return {
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      text: async () => body,
    };
  };
  impl.calls = calls;
  return impl;
}

/** Fake DNS resolver: resolves for every host except those in `fails`. */
function fakeResolve(fails = []) {
  const calls = [];
  const impl = async (host) => {
    calls.push(host);
    if (fails.includes(host)) throw new Error(`queryA ENOTFOUND ${host}`);
    return ['203.0.113.7'];
  };
  impl.calls = calls;
  return impl;
}

const LIVE_BRAND = { brand: { url: 'https://playground.omegajs.dev' }, cloud: { config: { projectId: 'omegajs-playground' } } };
const DEMO_BRAND = { brand: { url: 'https://sandbox-brand.example.com' }, cloud: { config: { projectId: 'demo-sandbox-brand' } } };

describe('verify-live', () => {
  test('verify: surface resolves the canonical URL and the apex + www hostnames', () => {
    const surface = resolveVerifySurface({ brand: { url: 'https://omegajs.dev' }, cloud: { config: { projectId: 'omegajs' } } });
    expect(surface.gated).toBe(null);
    expect(surface.url).toBe('https://omegajs.dev');
    expect(surface.hostnames).toStrictEqual(['omegajs.dev', 'www.omegajs.dev']);
  });

  test('verify: a subdomain brand verifies only its own host (www belongs to the apex brand)', () => {
    const surface = resolveVerifySurface(LIVE_BRAND);
    expect(surface.hostnames).toStrictEqual(['playground.omegajs.dev']);
  });

  test('verify: a demo-* brand is gated with a reason; a brand without brand.url too', () => {
    expect(resolveVerifySurface(DEMO_BRAND).gated).toMatch(/demo-sandbox-brand.*emulator-only/);
    expect(resolveVerifySurface({ cloud: { config: { projectId: 'omegajs' } } }).gated).toMatch(/no brand\.url configured/);
  });

  test('verify: a brand with a URL but NO cloud project is gated, not checked live', () => {
    const surface = resolveVerifySurface({ brand: { url: 'https://omegajs.dev' } });
    expect(surface.gated).toMatch(/no cloud project configured/);
  });

  test('verify: a default Pages brand.url is gated with the one reason, naming no hostname to check', () => {
    const surface = resolveVerifySurface({ brand: { url: 'https://dreamr-design.github.io/dreamr-web' }, cloud: { config: { projectId: 'dreamr' } } });
    expect(surface.gated).toBe('brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    expect(surface.hostnames).toStrictEqual([]);
  });

  test('verify site: 200 + text/html + a non-trivial body passes', async () => {
    const fetchImpl = fakeFetch();
    const result = await checkSite(resolveVerifySurface(LIVE_BRAND), { fetch: fetchImpl });

    expect(result.status).toBe('success');
    expect(result.error).toBe(null);
    expect(fetchImpl.calls).toStrictEqual(['https://playground.omegajs.dev']);
  });

  test('verify site: a non-200 fails, naming the status', async () => {
    const result = await checkSite(resolveVerifySurface(LIVE_BRAND), { fetch: fakeFetch({ status: 404 }) });
    expect(result.status).toBe('error');
    expect(result.error).toMatch(/404/);
  });

  test('verify site: the wrong content-type fails, naming what came back', async () => {
    const result = await checkSite(resolveVerifySurface(LIVE_BRAND), { fetch: fakeFetch({ headers: { 'content-type': 'application/json' } }) });
    expect(result.status).toBe('error');
    expect(result.error).toMatch(/application\/json/);
  });

  test('verify site: a trivial body fails (a 200 empty shell is not a live site)', async () => {
    const result = await checkSite(resolveVerifySurface(LIVE_BRAND), { fetch: fakeFetch({ body: '<html></html>' }) });
    expect(result.status).toBe('error');
    expect(result.error).toMatch(/body/);
  });

  test('verify site: a transport throw fails the check, carrying the message', async () => {
    const result = await checkSite(resolveVerifySurface(LIVE_BRAND), { fetch: fakeFetch({ throws: 'ECONNREFUSED' }) });
    expect(result.status).toBe('error');
    expect(result.error).toMatch(/ECONNREFUSED/);
  });

  test('verify domain: every hostname resolving passes; a failure names the host', async () => {
    const surface = resolveVerifySurface({ brand: { url: 'https://omegajs.dev' }, cloud: { config: { projectId: 'omegajs' } } });

    const resolve = fakeResolve();
    const ok = await checkDomain(surface, { resolve });
    expect(ok.status).toBe('success');
    expect(resolve.calls).toStrictEqual(['omegajs.dev', 'www.omegajs.dev']);

    const bad = await checkDomain(surface, { resolve: fakeResolve(['www.omegajs.dev']) });
    expect(bad.status).toBe('error');
    expect(bad.error).toMatch(/www\.omegajs\.dev/);
  });

  test('verify cloudflare: cf-ray or server: cloudflare passes, neither fails', async () => {
    const surface = resolveVerifySurface(LIVE_BRAND);

    const ray = await checkCloudflare(surface, { fetch: fakeFetch({ headers: { 'content-type': 'text/html', 'cf-ray': '8f3a1b2c3d4e5f60-IAD' } }) });
    expect(ray.status).toBe('success');

    const server = await checkCloudflare(surface, { fetch: fakeFetch({ headers: { 'content-type': 'text/html', server: 'cloudflare' } }) });
    expect(server.status).toBe('success');

    const bare = await checkCloudflare(surface, { fetch: fakeFetch({ headers: { 'content-type': 'text/html', server: 'GitHub.com' } }) });
    expect(bare.status).toBe('error');
    expect(bare.error).toMatch(/cloudflare/i);
  });

  test('verify legs: a deployed web target runs site + domain + cloudflare as verify:<name> rows', async () => {
    const fetchImpl = fakeFetch({ headers: { 'content-type': 'text/html', 'cf-ray': '8f3a-IAD' } });
    const rows = await runVerifyLegs(['web'], LIVE_BRAND, { fetch: fetchImpl, resolve: fakeResolve() });

    expect(rows.map((row) => row.service)).toStrictEqual(['verify:site', 'verify:domain', 'verify:cloudflare']);
    expect(rows.every((row) => row.status === 'success')).toBeTruthy();
  });

  test('verify legs: every type but web has no live surface and contributes no rows', async () => {
    const fetchImpl = fakeFetch();
    const rows = await runVerifyLegs(['backend', 'desktop', 'extension', 'mobile'], LIVE_BRAND, { fetch: fetchImpl, resolve: fakeResolve() });
    expect(rows).toStrictEqual([]);
    expect(fetchImpl.calls, 'no check ran for them').toStrictEqual([]);
  });

  test('verify legs: a demo-only brand records gated skips and touches NO transport', async () => {
    const fetchImpl = fakeFetch();
    const resolve = fakeResolve();
    const rows = await runVerifyLegs(['web'], DEMO_BRAND, { fetch: fetchImpl, resolve });

    expect(rows.map((row) => row.service)).toStrictEqual(['verify:site', 'verify:domain', 'verify:cloudflare']);
    expect(rows.every((row) => row.status === 'skipped')).toBeTruthy();
    expect(rows[0].reason).toMatch(/demo-sandbox-brand.*emulator-only/);
    expect(fetchImpl.calls, 'no network for a demo brand').toStrictEqual([]);
    expect(resolve.calls, 'no DNS for a demo brand').toStrictEqual([]);
  });

  test('verify legs: a brand with no cloud project records gated skips, never a live check', async () => {
    const fetchImpl = fakeFetch();
    const rows = await runVerifyLegs(['web'], { brand: { url: 'https://omegajs.dev' } }, { fetch: fetchImpl, resolve: fakeResolve() });

    expect(rows.every((row) => row.status === 'skipped')).toBeTruthy();
    expect(rows[0].reason).toMatch(/no cloud project configured/);
    expect(fetchImpl.calls).toStrictEqual([]);
  });

  test('verify legs: a dry run plans the sweep — skip rows, zero transport calls', async () => {
    const exploding = () => { throw new Error('a dry run must never touch the network'); };
    const rows = await runVerifyLegs(['web'], LIVE_BRAND, { fetch: exploding, resolve: exploding }, { dryRun: true });

    expect(rows.map((row) => row.service)).toStrictEqual(['verify:site', 'verify:domain', 'verify:cloudflare']);
    expect(rows.every((row) => row.status === 'skipped')).toBeTruthy();
    expect(rows[0].reason).toMatch(/dry-run/);
  });

  test('verify legs: a failed check comes back as an error row (the pipeline fails it like a deploy leg)', async () => {
    const rows = await runVerifyLegs(['web'], LIVE_BRAND, { fetch: fakeFetch({ status: 503 }), resolve: fakeResolve() });
    const site = rows.find((row) => row.service === 'verify:site');

    expect(site.status).toBe('error');
    expect(site.error).toMatch(/503/);
  });
});
