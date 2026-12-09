/**
 * Test: routes/user/connections provider log privacy. A provider's identity
 * check logs WHICH provider, WHOSE account and whether the token exchange
 * succeeded: never the tokens, the decoded profile or the identity response,
 * and no identity fetch runs with wonderful-fetch's `log: true`.
 *
 * The assertions read the captured `ctx` output; the call may REJECT after the
 * line under test is written (the hand-rolled omega has no Firestore). The one
 * stand-in is `wonderful-fetch`, replaced in this file's require cache: it
 * answers with a profile, so a leak has something to leak.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/backend/test');

// Replace wonderful-fetch BEFORE the providers are required: each does
// `require('wonderful-fetch')` at module load. The file runs in its own
// process, so the stand-in ends with it.
const fetchPath = require.resolve('wonderful-fetch');

const IDENTITY = { id: 'provider-user-1', user_id: 'provider-user-1', email: 'buyer@example.com', username: 'ianwieds', display_name: 'Ian Wiedenman' };

// One answer both identity shapes read: the flat profile Discord and Spotify
// return, and the `data: [user]` envelope Twitch's Helix and Kick's public API
// return. Either way it is the user's PII, which is the point of the leak check.
require.cache[fetchPath] = {
  id: fetchPath,
  filename: fetchPath,
  loaded: true,
  exports: async () => ({ ...IDENTITY, data: [{ ...IDENTITY }] }),
};

const google = require('../../../dist/omega/routes/user/connections/providers/google.js');
const discord = require('../../../dist/omega/routes/user/connections/providers/discord.js');
const spotify = require('../../../dist/omega/routes/user/connections/providers/spotify.js');
const twitch = require('../../../dist/omega/routes/user/connections/providers/twitch.js');
const kick = require('../../../dist/omega/routes/user/connections/providers/kick.js');

const UID = 'user-641';
const ACCESS_TOKEN = 'ya29.fake_access_token_641';
const REFRESH_TOKEN = '1//fake_refresh_token_641';

// A real id_token shape: jwt-decode only base64url-decodes it, and what it decodes
// to is the profile Google's provider used to log.
const ID_TOKEN_CLAIMS = { sub: 'google-641', email: 'buyer@example.com', name: 'Ian Wiedenman' };
const ID_TOKEN = [
  Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url'),
  Buffer.from(JSON.stringify(ID_TOKEN_CLAIMS)).toString('base64url'),
  'fake_signature_641',
].join('.');

const TOKENIZE_RESULT = {
  access_token: ACCESS_TOKEN,
  refresh_token: REFRESH_TOKEN,
  id_token: ID_TOKEN,
  token_type: 'Bearer',
  expires_in: 3599,
  scope: 'openid email profile',
};

// The material that must never appear on a line, whatever shape it is logged in.
const SECRETS = [ACCESS_TOKEN, REFRESH_TOKEN, ID_TOKEN, 'access_token', 'refresh_token', 'id_token'];
const PII = ['buyer@example.com', 'Ian Wiedenman', 'ianwieds', 'provider-user-1'];

/**
 * Run one provider's identity() step and return every line it wrote.
 * Console is captured too: `log: true` on a provider's fetch would print there.
 */
async function captureIdentityCheck(t, provider) {
  // An object argument is rendered whole, so a secret nested inside one is seen
  const render = (args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  const captured = [];
  const record = (...args) => captured.push(render(args));

  const ctx = { log: record, warn: record, error: record };
  const logged = captureConsole(t, ['log'], { raw: true });

  // The ONE context every step takes: `token` is the exchange response, and
  // `fetch` is the seam the stand-in above answers on
  await provider.identity({
    ctx,
    uid: UID,
    clientId: 'client-id-641',
    token: { ...TOKENIZE_RESULT },
    fetch: require('wonderful-fetch'),
  }).catch(() => {});

  return [...captured, ...logged.log.map(render)];
}

function assertPrivate({ lines, provider }) {
  const joined = lines.join(' | ');

  for (const secret of SECRETS) {
    assert.strictEqual(joined.includes(secret), false, `${provider} logged a credential: ${joined}`);
  }

  for (const value of PII) {
    assert.strictEqual(joined.includes(value), false, `${provider} logged the user's PII: ${joined}`);
  }

  const line = lines.find((l) => l.includes('identity()'));

  assert.ok(line, `${provider} logged no identity-check line at all: ${joined}`);
  assert.strictEqual(line.includes(`provider=${provider}`), true, `the line names the provider: ${line}`);
  assert.strictEqual(line.includes(UID), true, `the line names the account: ${line}`);
  assert.strictEqual(line.includes('tokenExchange=succeeded'), true, `and whether the exchange worked: ${line}`);
}

describe('Connections provider log privacy (provider + uid + outcome, never the tokens)', () => {
  test('google-logs-the-check-not-the-token-exchange-or-the-decoded-profile', async (t) => {
    assertPrivate({ lines: await captureIdentityCheck(t, google), provider: 'google' });
  });

  test('discord-logs-the-check-not-the-token-exchange-or-the-identity-response', async (t) => {
    assertPrivate({ lines: await captureIdentityCheck(t, discord), provider: 'discord' });
  });

  test('spotify-logs-the-check-not-the-token-exchange-or-the-identity-response', async (t) => {
    assertPrivate({ lines: await captureIdentityCheck(t, spotify), provider: 'spotify' });
  });

  test('twitch-logs-the-check-not-the-token-exchange-or-the-identity-response', async (t) => {
    assertPrivate({ lines: await captureIdentityCheck(t, twitch), provider: 'twitch' });
  });

  test('kick-logs-the-check-not-the-token-exchange-or-the-identity-response', async (t) => {
    assertPrivate({ lines: await captureIdentityCheck(t, kick), provider: 'kick' });
  });

  // A failed exchange still gets a line: that IS the outcome the line reports,
  // and a route that answered 400 with nothing logged was the other half of why
  // the response object was being dumped in the first place.
  test('a-token-exchange-that-came-back-empty-says-so', async () => {
    const captured = [];
    const ctx = { log: (...args) => captured.push(args.join(' ')), warn: () => {}, error: () => {} };

    await google.identity({ ctx, uid: UID, token: { id_token: ID_TOKEN } }).catch(() => {});

    assert.strictEqual(captured[0].includes('tokenExchange=failed'), true, `the line reports the failure: ${captured[0]}`);
  });
});
