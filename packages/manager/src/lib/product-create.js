/**
 * Create-on-missing for the product services: forms (Slapform), chat (Chatsy),
 * email (Replyify). The OPERATOR service account mints a brand-OWNED asset, so a
 * brand never borrows another brand's: the brand's own user on the product, then
 * the asset doc, shaped from a template doc and owned by that user.
 *
 * The mint stays minimal: the service's normal ensures converge every managed
 * field in the SAME run. The caller writes the id back into omega.json5, so a
 * rerun takes the converge path, and an existing user is reused by email.
 */
const { randomBytes, randomUUID } = require('node:crypto');
const chalk = require('chalk').default;

const { newAccount } = require('@omega.js/account');
const { deepMerge } = require('@omega.js/config/merge');
const { change } = require('./change.js');

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Random base62 string (rejection-free modulo is fine here — ids/keys,
 * not crypto material with uniformity proofs).
 * @param {number} size
 * @returns {string}
 */
function randomBase62(size) {
  const bytes = randomBytes(size);
  let out = '';
  for (let i = 0; i < size; i++) {
    out += BASE62[bytes[i] % BASE62.length];
  }
  return out;
}

/** New asset doc id — matches the products' visible 14-char convention. */
function generateAssetId() {
  return randomBase62(14);
}

/**
 * Ensure the brand has its own account on the product, the auth user and its
 * canonical users/{uid} doc: reuse by email, else make them, as one change.
 *
 * @param {object} context - Service context: `options` and the setup's `changes`
 * @param {object} spec
 * @param {object} spec.db - FirestoreREST on the product project (operator SA)
 * @param {object} spec.authAdmin - auth-admin client on the same SA
 * @param {string} spec.email - the brand's product-account email
 * @param {function} spec.resolvePassword - createPasswordResolver instance
 * @returns {Promise<{ uid: string }|null>} null: planned or refused
 */
async function ensureProductUser(context, { db, authAdmin, email, resolvePassword }) {
  const held = await authAdmin.getUserByEmail(email);

  // An account whose document was refused is only half made, so the rest of it is made now
  if (held && await db.getDoc(`users/${held.uid}`)) {
    console.log(`      ${chalk.green('✓')} Product user exists: ${chalk.cyan(email)} ${chalk.dim(`(${held.uid})`)}`);
    return { uid: held.uid };
  }

  // Not asked for on a dry run, where it would announce a seed
  let password = null;
  if (!held && !context.options?.dryRun) {
    let source;
    ({ password, source } = await resolvePassword(email));
    if (!password) {
      throw new Error(`no password available for ${email} (channel: ${source})`);
    }
    console.log(`      ${chalk.dim(`→ Password of ${email} via ${source}`)}`);
  }

  const made = await change(context, {
    what: held ? `create the document of the account ${email}` : `create the account ${email} with its document`,
    write: async () => {
      const { uid } = held || await authAdmin.createUser({ email, password });

      // Only the brand's programs use it, so it is a service. Written from here, since that project may
      // not run omega yet. What the product's own account function wrote first is kept, its API key too,
      // and gets a service's agreement.
      const record = newAccount({ uid, email, kind: 'service', disabled: held?.disabled }, {
        generators: {
          uuid: () => randomUUID(),
          randomId: () => randomBase62(8),
          apiKey: () => randomBase62(43),
        },
      });
      const { flags: { signupProcessed }, consent: { legal } } = record;
      const stored = await db.getDoc(`users/${uid}`);
      await db.setDoc(`users/${uid}`, deepMerge(record, stored, { flags: { signupProcessed }, consent: { legal } }));
      return uid;
    },
  });

  return made && { uid: made.answer };
}

/**
 * Mint a brand-owned product asset from a template doc.
 * @param {object} context - Service context: `options` and the setup's `changes`
 * @param {object} spec - Besides the fields below, what ensureProductUser takes
 * @param {string} spec.collection - 'forms' | 'chats' | 'agents' (the product's collection)
 * @param {string} spec.templateId - existing doc to shape-template from
 * @param {object} spec.overrides - fields the mint sets outright (beyond owner)
 * @returns {Promise<{ id: string }|null>} null: planned, or the asset or its owner refused
 */
async function createProductAsset(context, { collection, templateId, overrides = {}, ...account }) {
  const { db, email } = account;

  const template = await db.getDoc(`${collection}/${templateId}`);
  if (!template) {
    throw new Error(`template doc ${collection}/${templateId} not found: check the template id in omega.json5`);
  }

  const owner = await ensureProductUser(context, account);
  if (!owner && !context.options?.dryRun) return null;

  const id = generateAssetId();
  const made = await change(context, {
    what: `create a document in ${collection} for ${email} from the template ${templateId}`,
    // Product docs mirror their doc id in an `id` field: a copied donor id would
    // self-reference the WRONG doc. Donor usage counters copy as-is (their
    // shape is product-specific; the product resets them on its own cycle).
    write: () => db.setDoc(`${collection}/${id}`, {
      ...template,
      ...overrides,
      owner: owner.uid,
      ...(template.id !== undefined ? { id } : {}),
    }),
  });

  return made && { id };
}

module.exports = { createProductAsset, ensureProductUser, generateAssetId, randomBase62 };
