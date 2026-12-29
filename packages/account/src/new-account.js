/**
 * newAccount: the base record of an account, the one home of what a person's and a
 * service's look like. The schema's defaults plus what the sign-in named: the address,
 * the name and the time the account was made.
 *
 * A `person` has not agreed to the terms and is not finished: their browser adds that
 * part. A `service` is an account only programs use, so it is agreed and finished.
 */
const resolveAccount = require('./resolve-account.js');
const { stamp } = require('./stamp.js');

const ACCOUNT_KINDS = ['person', 'service'];

/**
 * @param {object} account
 * @param {string} account.uid - Its Firebase uid
 * @param {string|null} [account.email]
 * @param {{ first: string|null, last: string|null }|null} [account.name] - The name the provider gave
 * @param {'person'|'service'} account.kind
 * @param {string|Date|number} [account.created] - When it was made, as Auth words it (default now)
 * @param {boolean} [account.disabled] - Whether Auth has it turned off (default not)
 * @param {object} [options] - { generators: { uuid, randomId, apiKey } }: without them those fields are null
 * @returns {object} The whole record, ready to write
 * @throws {Error} On a kind that is neither of the two
 */
function newAccount({ uid, email, name, kind, created, disabled }, { generators } = {}) {
  if (!ACCOUNT_KINDS.includes(kind)) {
    throw new Error(`newAccount: kind is one of ${ACCOUNT_KINDS.join(' or ')}, got ${JSON.stringify(kind)}`);
  }

  // Auth names the moment in its own words ("Wed, 01 Jan 2025 00:00:00 GMT"), which stamp() does not read
  const made = created ? stamp(typeof created === 'string' ? new Date(created) : created) : stamp();

  return resolveAccount({
    owner: uid,
    auth: { uid, email, disabled },
    metadata: { created: made },
    ...(name ? { personal: { name } } : {}),
    ...(kind === 'service' ? {
      flags: { signupProcessed: true },
      consent: { legal: { status: 'granted', grantedAt: { ...made, source: 'service' } } },
    } : {}),
  }, { generators });
}

module.exports = { newAccount, ACCOUNT_KINDS };
