/**
 * PUT /admin/users - Turn an account off or on, or change its plan, the plan's end or its roles
 *
 * Admin-only. Each field sent does its own thing and nothing else, and every check comes before
 * any write. All of them change the record. `disabled` is `auth.disabled` there, by which the
 * backend refuses the account's key and token, and then the sign-in at Firebase Auth. Turning off
 * and the free plan are a 400 while a payment service still charges the account. It answers the
 * account as GET /admin/users reads it. Its params: the schema, schemas/admin/users/put.js.
 */
import { stamp } from '@omega.js/client/modules/stamp.js';
import { isPlainObject } from '@omega.js/config/merge';
import accounts from '../../../helpers/account.js';
import { requireAdmin } from '../../../helpers/guards.js';
import { sentFields } from '../../../helpers/schema.js';
import { lookUp } from '../../../libraries/look-up.js';
import { runningPlan } from '../../../libraries/person/may-end.js';
import { readAccount, ROLES } from './utils.js';

const { FREE_PLAN, givenPlan } = accounts;

// What can be changed: the first needs a sign-in, the rest a record
const RECORD_FIELDS = ['plan', 'expires', 'roles'];
const FIELDS = ['disabled', ...RECORD_FIELDS];

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  const { uid } = data;
  const sent = sentFields(data, ctx.request.data);
  const plans = plansOf(omega.config);
  const fault = faultOf(sent, { plans, isOwn: uid === user.auth.uid });

  if (fault) {
    return ctx.respond(fault, { code: 400 });
  }

  const account = await lookUp(() => readAccount(omega, { uid }));

  // An anonymous visitor has a sign-in and no record, so each field asks for what it changes
  if (
    ('disabled' in sent && !account?.auth)
    || (RECORD_FIELDS.some((field) => field in sent) && !account?.record)
  ) {
    return ctx.respond('User not found', { code: 404 });
  }

  // The lines from here on name the account acted on, not the admin who acts on it
  ctx = ctx.forUser(uid);

  // Neither ends a plan at the payment service. An admin acts here, on an account of their own
  // too, so the refusal is never the one that leads a person to their billing page
  const obstacle = sent.disabled === true || sent.plan === FREE_PLAN.id
    ? await runningPlan({ ctx, omega, uid, record: account.record, isOwn: false })
    : null;

  if (obstacle) {
    return ctx.respond(obstacle.message, { code: 400, additional: { code: obstacle.code } });
  }

  // The admin key is no account, so it has no uid
  const said = `Changed by ${user.auth.uid || 'the admin key'}`;
  const { writes, changes } = changesOf(sent, account, plans);

  // Two writes, each followed at once by its own line, so whatever changed says who changed it.
  // A record that cannot be written leaves the sign-in as it was
  if (changes.length) {
    const { updated, tag } = ctx.metadata({ tag: 'admin/users' });

    await omega.firebase.admin.firestore().doc(`users/${uid}`).update({
      ...writes,
      'metadata.updated': updated,
      'metadata.tag': tag,
    });
    ctx.log(`${said}: ${changes.join(', ')}`);
  }

  if ('disabled' in sent) {
    await setDisabled({ ctx, omega, uid, disabled: sent.disabled });
    ctx.log(`${said}: disabled ${account.auth.disabled} to ${sent.disabled}`);
  }

  // Track analytics
  analytics.event('admin/users', { action: 'update' });

  // Never printed: it is the person's whole record
  return ctx.respond({
    success: true,
    user: await lookUp(() => readAccount(omega, { uid })),
  }, { log: false });
};

/** The plans an account can be given: what the brand sells by subscription, and the free one. */
function plansOf(config) {
  const plans = (config.payment?.products || []).filter(({ type }) => type === 'subscription');

  return plans.some(({ id }) => id === FREE_PLAN.id)
    ? plans
    : [FREE_PLAN, ...plans];
}

/**
 * What is wrong with the fields that were sent, in the words of the 400.
 *
 * @param {object} sent - The fields sent
 * @param {object} options
 * @param {object[]} options.plans - The plans there are
 * @param {boolean} options.isOwn - Whether the caller changes their own account
 * @returns {string|null}
 */
function faultOf(sent, { plans, isOwn }) {
  if (!FIELDS.some((field) => field in sent)) {
    return `Nothing to change: send at least one of ${FIELDS.join(', ')}`;
  }

  if ('plan' in sent && !plans.some(({ id }) => id === sent.plan)) {
    return `Unknown plan "${sent.plan}". The plans are ${plans.map(({ id }) => id).join(', ')}`;
  }

  if ('expires' in sent && !isReadable(sent.expires)) {
    return `Unreadable expires "${sent.expires}". Send a date with its time and offset, such as 2027-01-31T23:59:59Z`;
  }

  const rolesFault = 'roles' in sent && rolesFaultOf(sent.roles);

  if (rolesFault) {
    return rolesFault;
  }

  // An admin locking themselves out is never what anyone meant
  if (isOwn && sent.disabled === true) {
    return 'You cannot disable your own account.';
  }

  if (isOwn && sent.roles?.admin === false) {
    return 'You cannot take the admin role from your own account.';
  }

  return null;
}

/** What is wrong with the roles that were sent, else null. */
function rolesFaultOf(roles) {
  const names = `The roles are ${ROLES.join(', ')}`;

  if (!isPlainObject(roles) || !Object.keys(roles).length) {
    return `Unreadable roles. Send an object with each role that changes, true or false. ${names}`;
  }

  for (const [role, held] of Object.entries(roles)) {
    if (!ROLES.includes(role)) {
      return `Unknown role "${role}". ${names}`;
    }

    if (typeof held !== 'boolean') {
      return `The role "${role}" is true or false`;
    }
  }

  return null;
}

/** Whether stamp() can read a date. */
function isReadable(date) {
  try {
    return !!stamp(date);
  } catch (e) {
    return false;
  }
}

/**
 * Turn a sign-in off or on. Off alone lets the open sessions run until their token ends, so it
 * revokes the refresh tokens as well.
 */
async function setDisabled({ ctx, omega, uid, disabled }) {
  const auth = omega.firebase.admin.auth();

  await auth.updateUser(uid, { disabled });

  if (disabled) {
    await auth.revokeRefreshTokens(uid)
      .catch((e) => ctx.warn(`Disabled, and its sessions could not be ended: ${e.message}`));
  }
}

/**
 * What the sent fields write into the record, each by its own path so that everything beside it
 * stays, and what changes, from what to what, in the words of the log.
 *
 * @param {object} sent - The fields sent, checked
 * @param {object} account - The account before the change, as readAccount() answers it
 * @param {object[]} plans - The plans there are
 * @returns {{ writes: object, changes: string[] }}
 */
function changesOf(sent, account, plans) {
  const writes = {};
  const changes = [];

  // An anonymous visitor has no record to mark: only the sign-in is switched
  if ('disabled' in sent && account.record) {
    writes['auth.disabled'] = sent.disabled;
    changes.push(`auth.disabled ${account.record.auth?.disabled === true} to ${sent.disabled}`);
  }

  if ('plan' in sent) {
    const current = account.record.subscription;
    const { product, status, payment, cancellation } = givenPlan(plans.find(({ id }) => id === sent.plan), current);

    writes['subscription.product.id'] = product.id;
    writes['subscription.product.name'] = product.name;
    writes['subscription.status'] = status;
    changes.push(`plan ${account.plan} to ${product.id}`);

    // A plan that had ended and is given back changes by its status alone
    if (account.subscriptionStatus && account.subscriptionStatus !== status) {
      changes.push(`status ${account.subscriptionStatus} to ${status}`);
    }

    // Alone by its path: what says that the person has paid before stays
    if (payment) {
      writes['subscription.payment.resourceId'] = payment.resourceId;
      changes.push(`${current.payment.provider} plan ${current.payment.resourceId} to none`);
    }

    if (cancellation) {
      writes['subscription.cancellation.pending'] = cancellation.pending;
      changes.push('cancellation pending to none');
    }
  }

  if ('expires' in sent) {
    const expires = stamp(sent.expires);

    writes['subscription.expires'] = expires;
    changes.push(`expires ${account.record.subscription?.expires?.timestamp || 'none'} to ${expires.timestamp}`);
  }

  for (const [role, held] of Object.entries(sent.roles || {})) {
    writes[`roles.${role}`] = held;
    changes.push(`roles.${role} ${account.roles[role] === true} to ${held}`);
  }

  return { writes, changes };
}
