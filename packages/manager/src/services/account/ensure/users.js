/**
 * Ensure the configured admin accounts exist in Firebase Auth with the resolved
 * passwords (lib/resolve-password.js) and carry roles.admin + the highest plan.
 * Then the audit, whatever was refused before it: ANY other user holding
 * roles.admin fails the service and stops the run.
 *
 * An entry with `account: true` is created or converged; one with `marketing`
 * alone only syncs the contact, and skips quietly when no auth user exists.
 */
const chalk = require('chalk').default;
const { givenPlan } = require('@omega.js/account/subscription');
const { targetsOfType } = require('@omega.js/config');
const { readDeployRecord } = require('@omega.js/devkit/deploy-record');
const { change } = require('../../../lib/change.js');
const { projectSignInProviders } = require('../../../lib/sign-in-providers.js');
const { writeWhenReady, GOOGLE_LIMIT_MS } = require('../../../lib/write-when-ready.js');

const NO_KEY = 'there is no Firebase key in the config yet (cloud.config.apiKey, which the cloud service saves)';

module.exports = async function ensureUsers(context) {
  const { authAdmin, admins } = context;
  const unchecked = [];
  // One backend makes them all: once it was waited for in vain, nobody waits for it again
  const backend = { isSilent: false };

  for (const [index, entry] of admins.entries()) {
    const { email } = entry;
    const label = `[${index + 1}/${admins.length}]`;

    if (entry.account) {
      const reason = await ensureAccount({ ...context, backend }, entry, label);
      if (reason) unchecked.push(reason);
      continue;
    }

    if (!entry.marketing) {
      console.log(`    ${label} ${chalk.dim(`⊘ ${email}: nothing to manage (account: false, marketing: false)`)}`);
      continue;
    }

    // Marketing-only: sync if the auth user exists, skip if not
    const user = await authAdmin.getUserByEmail(email);
    if (!user) {
      console.log(`    ${label} ${chalk.dim(`⊘ ${email}: no account (marketing-only, skipped)`)}`);
      continue;
    }

    console.log(`    ${label} ${chalk.cyan(email)} ${chalk.dim(user.uid)}: marketing-only`);
    await syncMarketing(context, email, user.uid);
  }

  // Audit: only account entries may hold roles.admin
  const allowedEmails = new Set(admins.filter((e) => e.account).map((e) => e.email));
  const unauthorized = await auditAdmins(context, allowedEmails);

  if (unauthorized.length > 0) {
    return { status: 'error', error: `Unauthorized admin accounts found: ${unauthorized.join(', ')}` };
  }
  if (unchecked.length > 0) {
    return { status: 'warned', reason: unchecked.join('; ') };
  }
};

/**
 * Create one account, or converge the password, the role and the contact of the one there.
 *
 * @param {Object} context - Handler context
 * @param {Object} entry - Its row in account.admins
 * @param {string} label - `[n/total]`, for its line
 * @returns {Promise<string|undefined>} Why its password could not be checked, when Google refused to
 */
async function ensureAccount(context, entry, label) {
  const { authAdmin, firestore, resolvePassword } = context;
  const { email } = entry;

  // password null only in a dry run whose seed doesn't exist yet; the
  // via-marker calls out the non-default channels (env pin, owner hook)
  const { password, source } = await resolvePassword(email);
  const via = source && source !== 'seed' ? ` ${chalk.dim(`· via ${source}`)}` : '';
  const user = await authAdmin.getUserByEmail(email);

  if (!user) {
    console.log(`    ${label} ${chalk.cyan(email)}: no account yet${via}`);
    await createAccount(context, { email, password });
    return;
  }

  const { words, toSet, refusal } = await checkPassword(context, email, password);
  console.log(`    ${label} ${chalk.cyan(email)} ${chalk.dim(user.uid)}: ${words}${via}`);
  if (toSet) {
    await change(context, {
      what: `set the password of ${email}`,
      write: () => authAdmin.updateUser(user.uid, { password }),
    });
  }

  logGoogleProvider(context, user);
  await ensureAdmin(context, { email, uid: user.uid, doc: await firestore.getDoc(`users/${user.uid}`) });

  if (entry.marketing) {
    await syncMarketing(context, email, user.uid);
  }

  return refusal;
}

/**
 * Look at the password in place. A write signs the admin out everywhere, so only Google's own
 * word that it is wrong asks for one: with no key, or a check Google refuses, nobody knows.
 *
 * @param {Object} context - Handler context
 * @param {string} email - The account's address
 * @param {string|null} password - Null on a dry run whose seed does not exist yet: a real run makes a new one, so it differs
 * @returns {Promise<{ words: string, toSet?: boolean, refusal?: string }>} `refusal`: why Google did not check it
 * @throws {Error} When Google does not answer
 */
async function checkPassword({ accountBackend, apiKey }, email, password) {
  if (!apiKey) {
    return { words: `password not checked, ${NO_KEY}` };
  }

  try {
    return password && await accountBackend.verifyPassword(email, password)
      ? { words: `${chalk.green('✓')} password OK` }
      : { words: 'password to set', toSet: true };
  } catch (error) {
    if (!error.unchecked) throw error;
    return {
      words: `${chalk.yellow('⚠')} password not checked${chalk.dim(`, Google says: ${error.message}`)}`,
      refusal: `the password of ${email} was not checked, Google says: ${error.message}`,
    };
  }
}

/** Whether this computer holds a record of a deploy of the brand's backend. */
function hasDeployed({ brandRoot, brandConfig }) {
  return targetsOfType(brandConfig, 'backend').some(({ name }) => readDeployRecord({ dir: brandRoot, target: name }));
}

/**
 * Make a new account through the brand's backend, a person's like any other, then give it its
 * role and plan. A refused step loses nothing: the next run finds what is missing and makes it.
 *
 * A backend this computer has deployed gets some minutes for its first answer. One it never
 * did is nothing to wait for: its first deploy runs this service again.
 */
async function createAccount(context, { email, password }) {
  const { accountBackend, backend, options } = context;

  const made = await change(context, {
    what: `create the account ${email}`,
    write: async () => {
      try {
        return await writeWhenReady(() => accountBackend.createAccount({ email, password }), {
          options,
          waits: (error) => error.notUp === true && !backend.isSilent && hasDeployed(context),
          message: 'Waiting for the first answer of the backend',
          limitMs: GOOGLE_LIMIT_MS,
        });
      } catch (error) {
        backend.isSilent ||= error.notUp === true;
        throw error;
      }
    },
    known: (error) => (error.notUp && !hasDeployed(context) ? 'the first omega deploy makes it' : undefined),
  });
  if (!made && !options?.dryRun) {
    return;
  }

  const uid = made?.answer.uid ?? null;
  if (uid) {
    logGoogleProvider(context, { providerData: [] });
  }

  // Not read first: its new document holds neither yet
  await ensureAdmin(context, { email, uid, doc: null });
}

/**
 * roles.admin + the highest-tier plan (last entry in payment.products) on the
 * Firestore user doc. Leaf-path merge write, so sibling fields survive.
 * Brands with no products manage only the role.
 *
 * @param {Object} context - Handler context
 * @param {string} account.email - The account's address, for the line
 * @param {string|null} account.uid - Its id, null on a dry run that would make it
 * @param {Object|null} account.doc - Its user doc as read, null for none
 */
async function ensureAdmin(context, { email, uid, doc }) {
  const { firestore, brandConfig } = context;

  const products = brandConfig.payment?.products || [];
  const maxProduct = products[products.length - 1];

  const hasAdmin = doc?.roles?.admin === true;
  const hasPlan = !maxProduct || doc?.subscription?.product?.id === maxProduct.id;

  if (hasAdmin && hasPlan) {
    console.log(`      ${chalk.green('✓')} Admin role set${maxProduct ? `, plan: ${chalk.cyan(maxProduct.id)}` : ''}`);
    return;
  }

  const gives = [];
  const data = {};
  const fieldPaths = [];

  if (!hasAdmin) {
    gives.push('the admin role');
    data.roles = { admin: true };
    fieldPaths.push('roles.admin');
  }
  if (!hasPlan) {
    gives.push(`the plan ${maxProduct.id}`);
    data.subscription = givenPlan(maxProduct, doc?.subscription);
    fieldPaths.push('subscription.product.id', 'subscription.product.name', 'subscription.status');
    if (data.subscription.payment) fieldPaths.push('subscription.payment.resourceId');
    if (data.subscription.cancellation) fieldPaths.push('subscription.cancellation.pending');
  }

  await change(context, {
    what: `give ${email} ${gives.join(' and ')}`,
    write: () => firestore.patchDoc(`users/${uid}`, data, fieldPaths),
  });
}

/**
 * All users with roles.admin == true, checked against the allowed emails.
 *
 * @returns {Promise<string[]>} Unauthorized admin descriptions (empty = clean)
 */
async function auditAdmins({ firestore, authAdmin }, allowedEmails) {
  const docs = await firestore.runQuery({
    from: [{ collectionId: 'users' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'roles.admin' },
        op: 'EQUAL',
        value: { booleanValue: true },
      },
    },
  });

  const unauthorized = [];

  for (const doc of docs) {
    const user = await authAdmin.getUser(doc.id);

    if (user && allowedEmails.has(user.email)) {
      console.log(`    ${chalk.green('✓')} Admin: ${chalk.cyan(user.email)} ${chalk.dim(doc.id)}`);
    } else if (user) {
      unauthorized.push(`${user.email || '?'} (${doc.id})`);
      console.log(`    ${chalk.red('✗')} Unauthorized admin: ${chalk.red(user.email || '?')} ${chalk.dim(doc.id)}`);
    } else {
      unauthorized.push(doc.id);
      console.log(`    ${chalk.red('✗')} Unauthorized admin (no auth record): ${chalk.red(doc.id)}`);
    }
  }

  return unauthorized;
}

/**
 * Whether the user has Google sign-in linked (informational: linking is a
 * manual browser step). A brand with Google sign-in off hears nothing of it.
 */
function logGoogleProvider({ brandConfig }, user) {
  if (!projectSignInProviders(brandConfig).google.enabled) {
    return;
  }

  const hasGoogle = user.providerData.some((p) => p.providerId === 'google.com');

  if (hasGoogle) {
    console.log(`      ${chalk.green('✓')} Google provider linked`);
  } else {
    console.log(`      ${chalk.red('✗')} Google provider not linked`);
  }
}

/**
 * Push the user's contact to the marketing providers via the backend.
 */
async function syncMarketing(context, email, uid) {
  const { accountBackend, apiKey } = context;

  if (!apiKey) {
    console.log(`      ${chalk.dim('⊘ Marketing sync skipped (no Firebase API key in the config)')}`);
    return;
  }

  await change(context, {
    what: `sync the marketing contact of ${email}`,
    write: () => accountBackend.syncMarketingContact(uid),
  });
}
