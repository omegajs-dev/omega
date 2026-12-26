/**
 * The referral pair the personas carry: the records a referrer's affiliate link
 * earned, and the attribution on the account that came in through it, both
 * derived from one table so the two halves can never disagree.
 */

const { getDaysAgo } = require('./persona-dates.js');

/**
 * Who each persona referred, by persona key → the personas that signed up
 * through its affiliate link. The referrals name REAL personas rather than
 * invented uids: the record a signup appends carries a uid and nothing else
 * (omega/libraries/signup/referral.js), so whether a referral CONVERTED
 * is a fact about the referred ACCOUNT (a paid plan converted, basic has not).
 * Inventing a status field here would invent a shape no referral has ever had.
 */
const PERSONA_REFERRALS = {
  // The affiliate owner the signup lane credits, an established referrer, so the
  // list a new referral lands on is never empty. It is the ONLY persona carrying
  // referrals: every persona demonstrates exactly its own scenario.
  referrer: ['premium-active', 'basic', 'premium-expired', 'refunded', 'referred'],
};

/**
 * Who referred each persona, by persona key → the persona whose affiliate link
 * it came in through. The INBOUND half of PERSONA_REFERRALS: a referral is two
 * facts on two docs (the record on the referrer's list, the attribution the
 * signup writes onto the arriving account), and the account carrying it is a
 * persona of its own, never a state added to one that demonstrates another.
 */
const PERSONA_REFERRED_BY = {
  referred: 'referrer',
};

/**
 * How long ago each referral in a persona's list signed up: a spread, so the
 * list reads as a history rather than a batch, and the newest is recent enough
 * to count towards the account page's "this month" stat.
 */
const REFERRAL_DAYS_AGO = [2, 9, 24, 51, 88];

// One derivation per assembled table: the inbound half (buildInboundReferral)
// reads the SAME records the referrer carries, so both halves wear one stamp.
// A second build would call Date.now() again and disagree by a millisecond.
const REFERRAL_FIXTURES = new WeakMap();

/**
 * The referral records a persona's affiliate link earned: the exact shape a
 * signup appends to the referrer's doc, `{ uid, timestamp }`, the timestamp an
 * ISO string (libraries/signup/referral.js writes `ctx.meta.startTime.timestamp`). No
 * `timestampUNIX`: the writer records one field. The writer lists a uid once, so the
 * persona who signs up through the link for real joins no second time.
 *
 * @param {string} key - The persona key
 * @param {object} accounts - Every account definition, keyed (referrals name real personas)
 * @returns {Array|null} The persona's `affiliate.referrals`, or null when it referred nobody
 */
function buildReferralFixtures(key, accounts) {
  const referred = PERSONA_REFERRALS[key];

  if (!referred) {
    return null;
  }

  let perTable = REFERRAL_FIXTURES.get(accounts);

  if (!perTable) {
    perTable = new Map();
    REFERRAL_FIXTURES.set(accounts, perTable);
  }

  if (perTable.has(key)) {
    return perTable.get(key);
  }

  const referrals = referred.map((referredKey, index) => {
    const account = accounts[referredKey];

    // A referral pointing at nobody is a uid the emulator cannot resolve: the
    // one thing seeding real personas exists to prevent, so it fails loudly.
    if (!account) {
      throw new Error(`Persona '${key}' is seeded as having referred '${referredKey}', which no persona defines`);
    }

    return {
      uid: account.uid,
      timestamp: getDaysAgo(REFERRAL_DAYS_AGO[index % REFERRAL_DAYS_AGO.length]).timestamp,
    };
  });

  perTable.set(key, referrals);

  return referrals;
}

/**
 * The attribution an account that arrived through an affiliate link carries:
 * `attribution.affiliate` (packages/account/src/schema.js), the code it came in
 * on, when the link was clicked, and the page it was clicked on. The stamp is
 * READ OFF the referrer's own record for this account, since both halves are the
 * SAME signup.
 *
 * @param {string} key - The persona key
 * @param {object} accounts - Every account definition, keyed
 * @param {string} domain - The brand's domain (the link they clicked)
 * @returns {object|null} The persona's `attribution.affiliate`, or null for one nobody referred
 */
function buildInboundReferral(key, accounts, domain) {
  const referrerKey = PERSONA_REFERRED_BY[key];

  if (!referrerKey) {
    return null;
  }

  const referrer = accounts[referrerKey];
  const record = (buildReferralFixtures(referrerKey, accounts) || []).find((referral) => referral.uid === accounts[key]?.uid);

  // Half a pair: an account claiming a referrer whose list never names it. The
  // referral panel would show a referrer nobody referred through.
  if (!referrer || !record) {
    throw new Error(`Persona '${key}' is seeded as referred by '${referrerKey}', which carries no referral for it`);
  }

  const code = referrer.properties?.affiliate?.code;

  return {
    code: code,
    timestamp: record.timestamp,
    url: `https://${domain}/?ref=${code}`,
    page: '/',
  };
}

module.exports = {
  buildReferralFixtures,
  buildInboundReferral,
};
