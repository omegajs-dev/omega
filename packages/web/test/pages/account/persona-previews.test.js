/**
 * The account page's REFERRALS and SESSIONS panels, rendered from the data a
 * seeded persona actually carries.
 *
 * The shapes are the ones the personas carry (packages/backend
 * src/test/test-accounts.js), never invented here: a fixture that only agrees with
 * the panel hides a real fault. The REAL modules run over their own real markup
 * in a page; the sessions route answers what the persona is signed in on.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const fs = require('node:fs');
const { accountPage, sectionModule, sessionRows } = require('../../lib/account-page.js');
const { accountSection, ACCOUNT_LAYOUT } = require('../../lib/account-markup.js');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * A referral as `routes/user/signup` appends it to the referrer's doc: the
 * referred account's uid and an ISO timestamp, and nothing else.
 */
function referral(uid, ago) {
  return { uid, timestamp: new Date(Date.now() - ago).toISOString() };
}

/**
 * A session as the seeder writes it and `GET /user/sessions` hands it back:
 * the Realtime Database record keyed by session id.
 */
function session(uid, platform, ip, ago) {
  const at = new Date(Date.now() - ago);

  return { uid, platform, ip, timestamp: at.toISOString(), timestampUNIX: Math.floor(at.getTime() / 1000) };
}

/**
 * The attribution an account that CAME IN through a referral carries:
 * `attribution.affiliate`, written by routes/user/signup from the request and
 * seeded onto the Referred persona (buildInboundReferral). Its timestamp is the
 * same ISO string the referrer's own list entry carries.
 */
function inboundReferral(code, ago) {
  const at = new Date(Date.now() - ago).toISOString();

  return { code, timestamp: at, url: `https://example.com/?ref=${code}`, page: '/' };
}

/**
 * The same block on an account NOBODY referred: the schema defaults
 * (packages/account/src/schema.js), which every real doc carries. The key is
 * always there, nulled, never missing.
 */
function noInboundReferral() {
  return { code: null, timestamp: null, url: null, page: null };
}

/**
 * The referrals panel, once for each account in turn on ONE page: what it reads as
 * after each, the way the page re-renders when another account signs in.
 * @param {object[]} documents - the accounts, in turn
 * @param {{ timeZone?: string }} [page] - the visitor's zone
 */
async function referralsPanels(documents, { timeZone } = {}) {
  const { call } = await accountPage({
    html: await accountSection('referrals'),
    modules: { referrals: sectionModule('referrals') },
    timeZone,
  });

  return call(({ account, referrals }, accounts) => accounts.map((stored) => {
    const $ = (id) => document.getElementById(id);
    referrals.loadData(account.userOf(stored));

    return {
      link: $('referral-code-input').value,
      total: $('total-referrals').textContent,
      recent: $('recent-referrals').textContent,
      badge: $('referrals-badge').textContent,
      list: $('referrals-list').textContent,
      referredBy: $('referred-by').classList.contains('d-none') ? null : { code: $('referred-by-code').textContent, time: $('referred-by-time').textContent },
    };
  }), documents);
}

describe('account-persona-previews', () => {
  test('the inbound line ships hidden in the markup', () => {
    // The premise the panel is built on: it UNHIDES. A layout that dropped the
    // class would show an empty "Referred by" to every account, and no assertion
    // over the panel alone could see it.
    const layout = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');
    const tag = layout.match(/<[a-z]+[^>]*\bid="referred-by"[^>]*>/);

    assert.ok(tag, 'the account layout carries the inbound-referral element');
    assert.match(tag[0], /class="[^"]*\bd-none\b/, 'and it ships hidden');
  });

  test('the referrals panel renders the referrals a persona carries', async () => {
    // The REFERRER persona's list, the only account seeded with referrals: every
    // persona demonstrates its own scenario, so the affiliate story is told by
    // the account built for it, and this is the list it carries.
    const referrals = [
      referral('_test-premium-active', 2 * DAY),
      referral('_test-basic', 9 * DAY),
      referral('_test-premium-expired', 24 * DAY),
      referral('_test-refunded', 51 * DAY),
    ];

    const [panel] = await referralsPanels([{ affiliate: { code: 'TESTREF', referrals } }]);

    for (const entry of referrals) {
      assert.ok(panel.list.includes(entry.uid), `the panel lists ${entry.uid}`);
    }

    assert.strictEqual(panel.total, '4', 'every referral is counted');
    assert.strictEqual(panel.badge, '4', 'and the nav badge agrees');
    assert.strictEqual(panel.link, 'https://brand.test?ref=TESTREF', 'the persona\'s own link');

    // An ISO timestamp is what a signup writes, and the panel must date it, never
    // do arithmetic on it (every real referral would read `NaN years ago`).
    assert.ok(!/NaN/.test(panel.list), 'no referral renders an unreadable date');
    assert.match(panel.list, /2 days ago/, 'the newest referral is dated from its ISO timestamp');
    assert.match(panel.list, /1 month ago/, 'and so is the oldest');
  });

  test('the referrals panel counts this month from the same timestamps', async () => {
    // "This month" is a UTC calendar month, so the recent referral is dated to keep
    // this assertion about the timestamp READ rather than about today's date.
    const now = new Date();
    const startOfMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const withinThisMonth = Math.min(now.getTime() - startOfMonth, 12 * HOUR);

    const [panel] = await referralsPanels([{
      affiliate: {
        code: 'TESTREF',
        referrals: [referral('_test-basic', withinThisMonth), referral('_test-refunded', 120 * DAY)],
      },
    }]);

    assert.strictEqual(panel.total, '2', 'both referrals are counted in the total');
    assert.strictEqual(panel.recent, '1', 'only the recent one counts towards this month');
  });

  test('the referrals panel starts this month at the UTC month start, wherever the visitor is', async () => {
    // Kiritimati is UTC+14 all year, so its month starts 14 hours off UTC's, before
    // it or, in the last 14 hours of a UTC month, after it. A referral between the
    // two counts by the UTC start alone.
    const AHEAD = 14 * HOUR;
    const now = Date.now();
    const utc = new Date(now);
    const wall = new Date(now + AHEAD);
    const utcStart = Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth(), 1);
    const localStart = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), 1) - AHEAD;
    const between = (utcStart + localStart) / 2;

    const [panel] = await referralsPanels(
      [{ affiliate: { code: 'TESTREF', referrals: [referral('_test-basic', now - between)] } }],
      { timeZone: 'Pacific/Kiritimati' },
    );

    assert.strictEqual(panel.recent, between >= utcStart ? '1' : '0', 'the referral counts as this month only if it came after the UTC month start');
  });

  test('an account that referred nobody still renders its empty state', async () => {
    const [panel] = await referralsPanels([{ affiliate: { code: 'FRESH', referrals: [] } }]);

    assert.strictEqual(panel.total, '0', 'nothing is counted');
    assert.match(panel.list, /No referrals yet/, 'and the panel says so');
  });

  test('the inbound line names who referred an account, and goes away when the next account carries none', async () => {
    // `omega.auth.listen` fires per auth state, so ONE page can render a second
    // account: Referred, then anyone else. Hiding is therefore an ACTIVE branch,
    // not the markup's default: without it the second account keeps reading
    // "Referred by TESTREF", a referral it never had.
    const [referred, next] = await referralsPanels([
      { affiliate: { code: 'OWNCODE', referrals: [] }, attribution: { affiliate: inboundReferral('TESTREF', 2 * DAY) } },
      { affiliate: { code: 'FRESH', referrals: [] }, attribution: { affiliate: noInboundReferral() } },
    ]);

    assert.deepStrictEqual(referred.referredBy, { code: 'TESTREF', time: '2 days ago' }, 'the code the signup came in on, dated off the same ISO stamp the referrer\'s half carries');
    assert.strictEqual(next.referredBy, null, 'and it is hidden again for one nobody referred');
  });

  test('the sessions panel renders the devices a persona is signed in on', async (t) => {
    const rows = await sessionRows(t, {
      client: { platform: 'windows', mobile: false, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36' },
      geolocation: { ip: '198.51.100.12', city: 'Manchester', region: 'England', country: 'GB' },
      created: { timestamp: new Date(Date.now() - (2 * HOUR)).toISOString(), timestampUNIX: Math.floor((Date.now() - (2 * HOUR)) / 1000) },
    }, {
      '_test-session-premium-active-1': session('_test-premium-active', 'ios', '198.51.100.229', 1 * HOUR),
      '_test-session-premium-active-2': session('_test-premium-active', 'linux', '198.51.100.230', 20 * HOUR),
      '_test-session-premium-active-3': session('_test-premium-active', 'mac', '198.51.100.227', 73 * HOUR),
    });

    // The seeded platforms, as the panel names them (getPlatformName).
    assert.deepStrictEqual(rows.map(({ label }) => label), ['Windows PC', 'iOS', 'Linux', 'macOS'], 'the browser in front of you, the phone, the linux box and the mac');
    assert.ok(rows[0].text.includes('Current'), 'and the browser in front of you is marked as the current session');
    assert.ok(rows[1].text.includes('198.51.100.229'), 'each device shows where it connected from');
    assert.ok(!rows.some(({ text }) => /NaN|Unknown Device/.test(text)), 'every device reads as a real device at a real time');
  });

  test('a persona signed in nowhere else still shows its current session', async (t) => {
    const rows = await sessionRows(t, {
      client: { platform: 'mac', mobile: false, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36' },
      geolocation: { ip: '192.0.2.44', city: 'San Diego', region: 'California', country: 'US' },
      created: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) },
    });

    assert.strictEqual(rows.length, 1, 'the panel is never empty for a signed-in account');
    assert.ok(rows[0].text.includes('Current'), 'the current session is always there');
  });
});
