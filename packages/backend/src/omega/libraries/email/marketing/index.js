/**
 * Marketing email library: contact syncing and campaign management, behind `ctx.email`
 * (docs/backend/email-system.md).
 *
 * Consent gate: add() and sync() skip users whose consent.marketing.status is the
 * literal string 'revoked' and return { blocked: 'consent', email }. Missing consent,
 * null, or any other value proceeds: legacy users have no consent field and must
 * keep syncing. remove() is always safe and stays ungated.
 */
const _ = require('lodash');

const { validate } = require('../validation.js');
const prepare = require('../prepare.js');
const { mailName, segmentName } = require('../constants.js');
const { resolveTemplateVars } = require('../template-vars.js');
const { mailUtm, tagLinks } = require('../utm.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { ROLES, DEFAULT_ROLES, roleOff, roleOn, rolesOff, roleProvider } = require('./roles.js');
const { summarizeResults } = require('./summarize-results.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');
const { instanceEnv } = require('../../env.js');
const { isCapturing } = require('../../capture-gate.js');
const { accountByEmail } = require('../../look-up.js');

function Marketing(ctx) {
  const self = this;

  self.ctx = ctx;
  self.omega = ctx.omega;
  self.admin = self.omega.firebase.admin;

  self.providers = Object.fromEntries(ROLES.map((role) => [role, roleOn(self.omega.config, role, { env: instanceEnv(self.omega) })]));

  return self;
}

// ============================================================
// Contact management (add / sync / remove / find)
// ============================================================

/**
 * Consent gate — true ONLY when consent.marketing.status is the literal string 'revoked'.
 * Missing consent, null, or any other value proceeds — legacy users have no consent field
 * and must keep syncing.
 *
 * @param {object|null|undefined} userDoc - User doc data (or null/undefined when no user exists)
 * @returns {boolean}
 */
function isMarketingRevoked(userDoc) {
  return userDoc?.consent?.marketing?.status === 'revoked';
}

/**
 * The failed checks of a `validate()` answer, each by name with its reason
 * (`localPart: Matches junk pattern`). A check's other fields (`domain`,
 * `localPart`, `matchedPrefix`) are parts of the address, so none rides along.
 *
 * @param {object} checks - The `checks` of a `validate()` answer
 * @returns {string}
 */
function failedChecks(checks) {
  return Object.entries(checks)
    .filter(([, check]) => check.valid === false)
    .map(([name, check]) => (check.reason ? `${name}: ${check.reason}` : name))
    .join(', ');
}

/**
 * Look up a user doc by email. Returns the doc data, or null when no user matches
 * OR the lookup fails (fail open: a rare duplicate add is recoverable; silently
 * dropping contacts is not).
 *
 * @param {object} admin - firebase-admin instance
 * @param {object} ctx - Assistant (for logging)
 * @param {string} email - Email address
 * @returns {Promise<object|null>}
 */
async function findUserByEmail(admin, ctx, email) {
  const account = await accountByEmail(admin, email).catch((e) => {
    ctx.error('Marketing: User lookup by email failed (proceeding without consent gate):', e);
    return null;
  });

  return account ? account.data() : null;
}

// Exposed as statics for plain-node unit tests (consent-gate.test.js,
// email/campaigns/config-fault.test.js)
Marketing.isMarketingRevoked = isMarketingRevoked;
Marketing.findUserByEmail = findUserByEmail;
Marketing.providerFailure = providerFailure;
Marketing.roleOff = roleOff;
Marketing.roleOn = roleOn;
Marketing.rolesOff = rolesOff;
Marketing.roleProvider = roleProvider;

Marketing.prototype.add = async function (options) {
  const self = this;
  const { email, company, source, customFields } = options;
  // A campaign may greet by them
  const firstName = mailName(options.firstName);
  const lastName = mailName(options.lastName);

  if (!email) {
    self.ctx.warn('Marketing.add(): No email provided, skipping');
    return {};
  }

  // Consent gate — if this email maps to a user who revoked marketing consent, never
  // re-add them. No user doc → proceed (pure newsletter contact). Lookup failure →
  // proceed (fail open, logged in findUserByEmail).
  const userDoc = await findUserByEmail(self.admin, self.ctx, email);
  // The lines name the account behind the address, where there is one
  const ctx = self.ctx.forUser(userDoc?.auth?.uid);

  if (isMarketingRevoked(userDoc)) {
    ctx.warn('Marketing.add(): Consent revoked, skipping');
    ctx.debug('Marketing.add(): Consent revoked for:', email);
    return { blocked: 'consent', email };
  }

  const validation = await validate(email, { env: instanceEnv(self.omega), ctx });
  if (!validation.valid) {
    ctx.warn(`Marketing.add(): Validation failed (${failedChecks(validation.checks)}), skipping`);
    ctx.debug('Marketing.add(): Validation failed for:', email, validation.checks);
    return { blocked: 'validation', email, checks: validation.checks };
  }

  if (isCapturing(ctx)) {
    ctx.log('Marketing.add(): Skipping providers (testing mode)');
    return {};
  }

  // Same trim remove() got: the address is this line's PAYLOAD, not its subject,
  // and it sits in Cloud Logging for the whole retention window. The line names
  // which providers are about to be asked; the address is at debug.
  ctx.log(`Marketing.add(): ${enabledProviders(self).join(', ') || 'no providers enabled'}`);
  ctx.debug('Marketing.add():', { email });

  const results = {};
  const promises = [];

  if (self.providers.campaigns) {
    promises.push(
      roleProvider('campaigns').addContact({ email, firstName, lastName, company, customFields, ctx })
        .then((r) => { results.campaigns = r; })
        .catch((e) => {
          ctx.error('Marketing.add(): campaigns failed:', redactTextForLog(e));
          results.campaigns = { success: false, error: e.message };
        })
    );
  }

  if (self.providers.newsletter) {
    promises.push(
      roleProvider('newsletter').addContact({ email, firstName, lastName, company, source, ctx })
        .then((r) => { results.newsletter = r; })
        .catch((e) => {
          ctx.error('Marketing.add(): newsletter failed:', redactTextForLog(e));
          results.newsletter = { success: false, error: e.message };
        })
    );
  }

  await Promise.all(promises);

  // Each provider answers with its own payload (a contact record, a
  // subscriber), and every one carries the address back. The verdict per
  // provider is what the line is for; the payloads are at debug.
  ctx.log('Marketing.add() result:', summarizeResults(results));
  ctx.debug('Marketing.add() result:', results);

  return results;
};

Marketing.prototype.sync = async function (userDocOrUid) {
  const self = this;
  const ctx = self.ctx.forUser(typeof userDocOrUid === 'string' ? userDocOrUid : _.get(userDocOrUid, 'auth.uid'));

  let userDoc;

  if (typeof userDocOrUid === 'string') {
    // A read that failed is thrown: `{}` would tell the caller there was nobody to add
    const snap = await self.admin.firestore().doc(`users/${userDocOrUid}`).get();

    if (!snap.exists) {
      ctx.warn(`Marketing.sync(): User ${userDocOrUid} not found, skipping`);
      return {};
    }

    userDoc = snap.data();
  } else {
    userDoc = userDocOrUid;
  }

  const email = _.get(userDoc, 'auth.email');

  if (!email) {
    ctx.warn('Marketing.sync(): No email found in user doc, skipping');
    return {};
  }

  // Consent gate — never re-add a user who revoked marketing consent (payment-event
  // syncs, admin re-syncs, and batch syncs all funnel through here).
  if (isMarketingRevoked(userDoc)) {
    ctx.warn('Marketing.sync(): Consent revoked, skipping');
    ctx.debug('Marketing.sync(): Consent revoked for:', email);
    return { blocked: 'consent', email };
  }

  const validation = await validate(email, { env: instanceEnv(self.omega), ctx });
  if (!validation.valid) {
    ctx.warn(`Marketing.sync(): Validation failed (${failedChecks(validation.checks)}), skipping`);
    ctx.debug('Marketing.sync(): Validation failed for:', email, validation.checks);
    return { blocked: 'validation', email, checks: validation.checks };
  }

  if (isCapturing(ctx)) {
    ctx.log('Marketing.sync(): Skipping providers (testing mode)');
    return {};
  }

  // The address is the payload here too: the line names the providers.
  ctx.log(`Marketing.sync(): ${enabledProviders(self).join(', ') || 'no providers enabled'}`);
  ctx.debug('Marketing.sync():', { email });

  // A campaign may greet by them
  const firstName = mailName(_.get(userDoc, 'personal.name.first'));
  const lastName = mailName(_.get(userDoc, 'personal.name.last'));
  const source = _.get(userDoc, 'attribution.last.tags.utm_source');
  const results = {};
  const promises = [];

  if (self.providers.campaigns) {
    promises.push(
      roleProvider('campaigns').buildFields(userDoc, { ctx }).then((customFields) =>
        roleProvider('campaigns').addContact({ email, firstName, lastName, customFields, ctx })
      ).then((r) => { results.campaigns = r; })
        .catch((e) => {
          ctx.error('Marketing.sync(): campaigns failed:', redactTextForLog(e));
          results.campaigns = { success: false, error: e.message };
        })
    );
  }

  if (self.providers.newsletter) {
    promises.push(
      roleProvider('newsletter').addContact({
        email, firstName, lastName, source,
        customFields: roleProvider('newsletter').buildFields(userDoc),
        ctx,
      }).then((r) => { results.newsletter = r; })
        .catch((e) => {
          ctx.error('Marketing.sync(): newsletter failed:', redactTextForLog(e));
          results.newsletter = { success: false, error: e.message };
        })
    );
  }

  await Promise.all(promises);

  // The provider payloads carry the address back — verdict at log, payloads at
  // debug. A sync's payloads also echo the custom fields built from the
  // user doc (name, plan, attribution), which is more of the same class.
  ctx.log('Marketing.sync() result:', summarizeResults(results));
  ctx.debug('Marketing.sync() result:', results);

  return results;
};

Marketing.prototype.remove = async function (email, { uid } = {}) {
  const self = this;
  // It is handed an address alone, so whoever calls it says whose that is
  const ctx = self.ctx.forUser(uid);

  if (!email) {
    ctx.warn('Marketing.remove(): No email provided, skipping');
    return {};
  }

  if (isCapturing(ctx)) {
    ctx.log('Marketing.remove(): Skipping providers (testing mode)');
    return {};
  }

  // The address is PII that would sit in Cloud Logging for the whole retention
  // window, so it goes at debug; the log line says which providers are asked.
  ctx.log(`Marketing.remove(): ${enabledProviders(self).join(', ') || 'no providers enabled'}`);
  ctx.debug('Marketing.remove():', { email });

  const results = {};
  const promises = [];

  if (self.providers.campaigns) {
    promises.push(
      roleProvider('campaigns').removeContact(email, { ctx })
        .then((r) => { results.campaigns = r; })
        .catch((e) => {
          ctx.error('Marketing.remove(): campaigns failed:', redactTextForLog(e));
          results.campaigns = { success: false, error: e.message };
        })
    );
  }

  if (self.providers.newsletter) {
    promises.push(
      roleProvider('newsletter').removeContact(email, { ctx })
        .then((r) => { results.newsletter = r; })
        .catch((e) => {
          ctx.error('Marketing.remove(): newsletter failed:', redactTextForLog(e));
          results.newsletter = { success: false, error: e.message };
        })
    );
  }

  await Promise.all(promises);

  // Each provider answers with its own payload (a contact record, a
  // subscriber), and every one of them carries the address back. The
  // verdict per provider is what the line is for; the payloads are at debug.
  ctx.log('Marketing.remove() result:', summarizeResults(results));
  ctx.debug('Marketing.remove() result:', results);

  return results;
};

/**
 * Whether an address is on this brand's lists. A plain test run asks no provider, as every
 * other contact call here.
 *
 * @param {string} email - The address
 * @param {object} [options] - { uid }: the account behind it, which the lines name
 * @returns {Promise<{ campaigns: object|null, newsletter: object|null }>} Each role as
 *   `{ listed, status }`, `status` the provider's own word for the contact where it has one, or
 *   null for a role that was not asked
 * @throws {Error} When a provider did not answer: never read as "not listed"
 */
Marketing.prototype.find = async function (email, { uid } = {}) {
  const self = this;
  const ctx = self.ctx.forUser(uid);

  if (isCapturing(ctx)) {
    ctx.log('Marketing.find(): Skipping providers (testing mode)');
    return { campaigns: null, newsletter: null };
  }

  ctx.log(`Marketing.find(): ${enabledProviders(self).join(', ') || 'no providers enabled'}`);
  ctx.debug('Marketing.find():', { email });

  const [campaigns, newsletter] = await Promise.all(['campaigns', 'newsletter'].map(async (role) => {
    if (!self.providers[role]) {
      return null;
    }

    const contact = await roleProvider(role).findContact(email, { ctx });

    return ROLE_LISTING[role](contact, ctx);
  }));

  ctx.debug('Marketing.find() result:', { campaigns, newsletter });

  return { campaigns, newsletter };
};

// What the contact a role's provider holds, or null for none, says of this brand's own list
const ROLE_LISTING = {
  // SendGrid holds the contacts of every brand of a company together, so its list says
  campaigns: (contact, ctx) => ({ listed: !!contact?.list_ids?.includes(roleProvider('campaigns').getListId({ ctx })), status: null }),
  // A publication is one brand's
  newsletter: (contact) => ({ listed: !!contact, status: contact?.status || null }),
};

/**
 * The providers a contact call will be asked of, by name.
 *
 * @param {object} self - The Marketing instance.
 * @returns {Array<string>} The enabled provider keys.
 */
function enabledProviders(self) {
  return Object.keys(self.providers).filter((provider) => self.providers[provider]);
}

// ============================================================
// Campaign management
// ============================================================

/**
 * Create and optionally schedule a marketing campaign across the roles it names that are on:
 * resolve template variables, render the content (markdown in data.content.message,
 * or the internal `contentHtml`), resolve the segment keys on each role's provider
 * and then the campaigns audience, and dispatch. An unreadable send time (thrown), or a
 * key or an audience that resolves to nothing, fails with a coded 400 naming it: nothing is sent.
 *
 * @param {object} settings - name, subject, preheader, template, data, sender,
 *   segments/excludeSegments (keys), lists, all, sendAt ('now', a time prepare.normalizeSendAt()
 *   reads, none for a draft), group, categories, test, providers (roles, else DEFAULT_ROLES)
 * @returns {{ campaigns?: object, newsletter?: object }} Per role sent through, or per role asked while all are off
 */
Marketing.prototype.sendCampaign = async function (settings) {
  const self = this;
  const omega = self.omega;
  const ctx = self.ctx;

  const asked = settings.providers || DEFAULT_ROLES;
  const roles = asked.filter((role) => self.providers[role]);
  const notRoles = asked.filter((word) => !ROLES.includes(word));

  // A word that is no role would quietly narrow the send, so nothing is sent
  if (notRoles.length) {
    const fault = providerFailure(errorWithCode(`Campaign "${settings.name}": ${notRoles.join(', ')} is not a role (${ROLES.join(', ')})`, 400));
    ctx.log('Marketing.sendCampaign() results:', fault.error);
    return Object.fromEntries(notRoles.map((word) => [word, fault]));
  }

  // Every role off: each one's result says why. No code, since a role turned back on heals it
  const env = instanceEnv(omega);
  const off = rolesOff(omega.config, asked, { env });

  if (off) {
    ctx.log('Marketing.sendCampaign() results:', off);
    return Object.fromEntries(asked.map((role) => [role, { success: false, error: rolesOff(omega.config, [role], { env }) }]));
  }

  // --- 1. Resolve template variables ---
  const brand = omega.config?.brand;
  // Every role reads one send time: none is a draft, else 'now' or the UTC instant it is due
  const dueAt = prepare.normalizeSendAt(settings.sendAt);
  const sendAt = settings.sendAt && (dueAt === null ? 'now' : new Date(dueAt * 1000).toISOString());
  let resolved = { ...resolveTemplateVars(settings, brand), sendAt };

  // No testing run mails a real subscriber: a send through the campaigns role is
  // always a test one, extended mode included (a newsletter post is a draft there)
  if (settings.test || (ctx.isTesting() && roles.includes('campaigns'))) {
    ctx.log('Marketing.sendCampaign(): TEST MODE, to the test address alone');
    resolved = {
      ...resolved,
      test: true,
      name: `[TEST] ${resolved.name}`,
      // Beehiiv's group: the campaigns role makes one of the address itself (testAudience())
      segments: ['test_admin'],
      excludeSegments: [],
      lists: [],
      all: false,
    };
  }

  // --- 2. Render content ---
  // Newsletter generator pre-renders HTML and passes it as top-level contentHtml.
  // Human-authored campaigns pass markdown in data.content.message.
  const callerContent = resolved.data?.content || {};
  const contentHtml = resolved.contentHtml
    || callerContent.html
    || prepare.renderContent({ content: callerContent.message });

  ctx.log('Marketing.sendCampaign():', {
    name: resolved.name,
    providers: roles,
    sendAt: settings.sendAt || 'draft',
  });

  // --- 3. Resolve each role's audience before anything is sent ---
  const audiences = {};
  const results = {};

  for (const role of roles) {
    await ROLE_LEGS[role].audience(ctx, resolved)
      .then((audience) => { audiences[role] = audience; })
      .catch((e) => { results[role] = providerFailure(e); });
  }

  // --- 4. Dispatch: a coded 400 (a bad key, an audience of nobody) holds every
  // role, while a code-less failure fails its own role and the others send ---
  const held = Object.values(results).some((result) => result.code === 400);

  try {
    if (!held) {
      await Promise.all(Object.keys(audiences).map((role) => ROLE_LEGS[role].send(ctx, resolved, contentHtml, audiences[role])
        .then((r) => { results[role] = r; })
        .catch((e) => { results[role] = providerFailure(e); })));
    }
  } finally {
    for (const audience of Object.values(audiences)) {
      if (audience.cleanup) {
        await audience.cleanup();
      }
    }
  }

  // A provider's result carries its send id and, on a failure, whatever the
  // provider said: verdict at log, the payloads at debug.
  ctx.log('Marketing.sendCampaign() results:', summarizeResults(results));
  ctx.debug('Marketing.sendCampaign() results:', results);

  return results;
};

Marketing.prototype.cancelCampaign = async function (campaignId) {
  this.ctx.log('Marketing.cancelCampaign():', campaignId);
  return roleProvider('campaigns').cancelSingleSend(campaignId);
};

Marketing.prototype.getCampaign = async function (campaignId) {
  return roleProvider('campaigns').getSingleSend(campaignId);
};

Marketing.prototype.listCampaigns = async function (options) {
  return roleProvider('campaigns').listSingleSends(options);
};

// ============================================================
// Campaign delivery per role (private)
// ============================================================

/**
 * Convert a provider throw into the result shape callers read.
 *
 * A CODED error keeps its code: the campaigns cron needs it to tell a permanent
 * config hole (400) from a transient provider failure, or it would retry the
 * campaign forever. The key is OMITTED when the error has no code: results are
 * persisted on the campaign doc, and Firestore rejects undefined field values.
 *
 * @param {Error} error
 * @returns {{ success: false, error: string, code?: number }}
 */
function providerFailure(error) {
  return error.code
    ? { success: false, error: error.message, code: error.code }
    : { success: false, error: error.message };
}

/**
 * Whether a campaign's send counts as a success, and so is stored as `sent`.
 *
 * @param {object} results - One result per email role, or `{ push }` from notification.send()
 * @returns {boolean} True when a role succeeded, or a push token was sent to or captured
 */
Marketing.campaignSucceeded = (results) => Object.values(results).some((result) => result.success || result.sent > 0 || result.captured > 0);

/**
 * The `utm_` values of a campaign's mail through one role. Each role is a kind of mail of its
 * own, so one campaign can carry other values on each.
 *
 * @param {object} ctx - The Marketing instance's ctx
 * @param {string} role - The role word
 * @param {object} settings - Resolved campaign settings
 * @returns {object} mailUtm()'s answer
 */
function campaignUtm(ctx, role, settings) {
  return mailUtm(ctx.omega.config, {
    kind: role,
    name: settings.name || settings.template || 'campaign',
    utm: settings.utm,
  });
}

/**
 * The campaigns role: prepare → render → create Single Send → schedule.
 *
 * @param {object} ctx - The Marketing instance's ctx (its `omega` resolves the brand)
 * @param {object} settings - Resolved campaign settings
 * @param {string} contentHtml - Pre-rendered HTML body
 * @param {object} audience - campaignsAudience()'s `{ sendTo, excludeSegments }`
 * @returns {{ success: boolean, id?: string, scheduled?: boolean, error?: string }}
 */
async function sendCampaignsEmail(ctx, settings, contentHtml, audience) {
  // --- Prepare ---
  const { brand, brandDomain, company } = prepare.resolveBrand(ctx.omega);
  const { from, groupId } = prepare.resolveSender(
    { sender: settings.sender || 'marketing', from: settings.from, group: settings.group },
    brand,
    brandDomain,
    ctx.omega,
  );
  const categories = prepare.buildCategories('marketing', brand.id, settings.categories);
  const signoff = prepare.resolveSignoff(settings.signoff);

  // --- Render ---
  // Marketing Single Sends can't use per-recipient HMAC links (one HTML for all recipients).
  // Use the provider's ASM tag instead: replaced with a real per-recipient URL at delivery time.
  const unsubscribeUrl = '<%asm_group_unsubscribe_raw_url%>';

  const templateData = prepare.buildTemplateData({
    brand,
    company,
    subject: settings.subject,
    preview: settings.preheader,
    contentHtml,
    signoff,
    unsubscribeUrl,
    categories,
    callerData: settings.data,
  });

  const rendered = await prepare.render({
    brand,
    template: settings.template || 'card',
    data: templateData,
    utm: campaignUtm(ctx, 'campaigns', settings),
  });

  // --- Create Single Send ---
  const provider = roleProvider('campaigns');
  const createResult = await provider.createSingleSend({
    name: settings.name,
    subject: settings.subject,
    from,
    sendTo: audience.sendTo,
    excludeSegments: audience.excludeSegments,
    asmGroupId: groupId,
    categories,
    htmlContent: rendered.html,
  });

  if (!createResult.success) {
    return createResult;
  }

  // --- Schedule ---
  if (!settings.sendAt) {
    return { success: true, id: createResult.id, scheduled: false };
  }

  const scheduleResult = await provider.scheduleSingleSend(createResult.id, settings.sendAt);

  if (!scheduleResult.success) {
    return { success: false, id: createResult.id, error: scheduleResult.error };
  }

  return { success: true, id: createResult.id, scheduled: true };
}

/**
 * The newsletter role: one post, sent or scheduled, and only ever a draft on a
 * testing run. Its title is the subject (else the name), and the settings'
 * `contentTags` ride along as the post's tags. Its body is tagged here, a finished one too.
 *
 * @param {object} ctx - The Marketing instance's ctx (its config, and `isTesting()`)
 * @param {object} settings - Resolved campaign settings
 * @param {string} contentHtml - Pre-rendered HTML body
 * @param {object} audience - newsletterAudience()'s `{ segments, excludeSegments }` ids
 * @returns {{ success: boolean, id?: string, scheduled?: boolean, error?: string }}
 */
async function sendNewsletterPost(ctx, settings, contentHtml, audience) {
  const utm = campaignUtm(ctx, 'newsletter', settings);

  return roleProvider('newsletter').createPost({
    title: settings.subject || settings.name,
    subject: settings.subject,
    preheader: settings.preheader,
    content: tagLinks(contentHtml, utm),
    tagged: Object.keys(utm).length > 0,
    contentTags: settings.contentTags,
    status: ctx.isTesting() ? 'draft' : 'confirmed',
    sendAt: settings.sendAt,
    segments: audience.segments,
    excludeSegments: audience.excludeSegments,
  });
}

/**
 * A role's segment keys as its provider's ids. A key the provider does not know
 * throws a coded 400 naming it; a campaign with no keys never lists segments.
 *
 * @param {object} ctx - The Marketing instance's ctx (its config names the brand's segments)
 * @param {string} role - The role word
 * @param {object} settings - Resolved campaign settings (segment keys)
 * @returns {Promise<{ segments: string[], excludeSegments: string[] }>}
 */
async function segmentIds(ctx, role, settings) {
  const keys = { segments: settings.segments || [], excludeSegments: settings.excludeSegments || [] };
  const all = [...keys.segments, ...keys.excludeSegments];

  if (!all.length) {
    return keys;
  }

  const idMap = await roleProvider(role).resolveSegmentIds();
  const idOf = (key) => idMap[segmentName(key, ctx.omega.config)];
  const unknown = all.filter((key) => !idOf(key));

  if (unknown.length) {
    throw errorWithCode(`Campaign "${settings.name}": segment ${unknown.join(', ')} resolves to nothing on the ${role} provider`, 400);
  }

  return { segments: keys.segments.map(idOf), excludeSegments: keys.excludeSegments.map(idOf) };
}

/**
 * The newsletter role's audience: its segment ids, nothing to clean up.
 *
 * @param {object} ctx - The Marketing instance's ctx
 * @param {object} settings - Resolved campaign settings (segment keys)
 * @returns {Promise<{ segments: string[], excludeSegments: string[] }>}
 */
async function newsletterAudience(ctx, settings) {
  // Its test segment holds the brand's address on a test run too, so a brand with none is refused
  // by the key it lacks, before Beehiiv is asked
  if (settings.test) {
    prepare.contactAddress(ctx.omega);
  }

  return segmentIds(ctx, 'newsletter', settings);
}

/**
 * The campaigns role's audience of a test campaign: a temp segment of the test address alone.
 * A segment finds only a contact, so SendGrid gets the brand's address as one. It is on no list,
 * so of the real campaigns only one to every contact (`all: true`) reaches it. The made-up address
 * of a test run is not handed over.
 *
 * @param {object} ctx - The Marketing instance's ctx
 * @returns {Promise<{ sendTo: object, excludeSegments: string[], cleanup: Function }>}
 */
async function testAudience(ctx) {
  const provider = roleProvider('campaigns');
  const address = prepare.testAddress(ctx.omega);

  if (!ctx.isTesting()) {
    const taken = await provider.upsertContacts({ contacts: [{ email: address }], ctx });

    if (!taken.success) {
      throw new Error(`SendGrid did not take the test address as a contact: ${taken.error}`);
    }
  }

  const { segmentId, cleanup } = await provider.createAddressSegment(address, ctx.omega.config?.brand?.id);

  return { sendTo: { segment_ids: [segmentId] }, excludeSegments: [], cleanup };
}

/**
 * The campaigns role's audience: its segments scoped to the brand (temp
 * segments, removed by `cleanup`), else the lists, else the brand list. An
 * audience that resolves to nobody throws a coded 400 naming its keys.
 *
 * @param {object} ctx - The Marketing instance's ctx
 * @param {object} settings - Resolved campaign settings (segment keys)
 * @returns {Promise<{ sendTo: object, excludeSegments: string[], cleanup: Function }>}
 */
async function campaignsAudience(ctx, settings) {
  if (settings.test) {
    return testAudience(ctx);
  }

  const provider = roleProvider('campaigns');
  const brandId = ctx.omega.config?.brand?.id;
  const keys = { segments: settings.segments || [], excludeSegments: settings.excludeSegments || [] };
  const ids = await segmentIds(ctx, 'campaigns', settings);
  const cleanups = [];
  const cleanup = async () => {
    for (const fn of cleanups) {
      await fn();
    }
  };
  // One temp segment ANDing the given ones with the brand; none means nobody
  const scoped = async (providerIds, segmentKeys, skipBrandFilter) => {
    const temp = await provider.createBrandScopedSegment(providerIds, brandId, { skipBrandFilter });

    if (!temp) {
      throw errorWithCode(`Campaign "${settings.name}": segment ${segmentKeys.join(', ')} resolves to no audience`, 400);
    }

    cleanups.push(temp.cleanup);
    return temp.segmentId;
  };

  try {
    const sendTo = {};

    if (settings.all) {
      sendTo.all = true;
    } else if (ids.segments.length) {
      sendTo.segment_ids = [await scoped(ids.segments, keys.segments, false)];
    } else if (settings.lists?.length) {
      sendTo.list_ids = settings.lists;
    } else if (provider.getListId()) {
      sendTo.list_ids = [provider.getListId()];
    } else {
      throw errorWithCode(`Campaign "${settings.name}" resolves to no audience: no segments, no lists, and no brand list`, 400);
    }

    const excludeSegments = ids.excludeSegments.length
      ? [await scoped(ids.excludeSegments, keys.excludeSegments, true)]
      : [];

    return { sendTo, excludeSegments, cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

// Each role's legs: `audience(ctx, settings)` builds what its sender reads
// before anything is sent, then `send(ctx, settings, contentHtml, audience)`
const ROLE_LEGS = {
  campaigns: { audience: campaignsAudience, send: sendCampaignsEmail },
  newsletter: { audience: newsletterAudience, send: sendNewsletterPost },
};

module.exports = Marketing;
