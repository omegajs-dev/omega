/**
 * Transactional email library: builds and sends individual emails via SendGrid, behind
 * `ctx.email.send(settings)`.
 *
 * Pipeline: prepare (shared) → recipients (transactional-only) → render → deliver
 * (docs/backend/email-system.md).
 */
const _ = require('lodash');
const moment = require('moment');
const powertools = require('node-powertools');
const pushid = require('pushid');
const { mergeValue } = require('@omega.js/config/merge');

const { SEND_AT_LIMIT, SENDGRID_TIMEOUT_MS, mailName } = require('../constants.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const prepare = require('../prepare.js');
const { mailUtm, tagLinks } = require('../utm.js');
const { instanceEnv } = require('../../env.js');
const { isCapturing } = require('../../capture-gate.js');
const { lookUp } = require('../../look-up.js');
const { User } = require('../../../helpers/account.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');
const { recordCaptured } = require('../../../../test/utils/email-capture.js');

function Transactional(ctx) {
  const self = this;

  self.ctx = ctx;
  self.omega = ctx.omega;
  self.admin = self.omega.firebase.admin;

  return self;
}

/**
 * Build a complete SendGrid email object from settings.
 *
 * @param {object} settings - Email settings (to, cc, bcc, subject, template, etc.), with `utm` the
 *   `utm_` values of its links that win over the config's, `false` for none at all
 * @returns {object} SendGrid-ready email object
 * @throws {Error} On validation failure
 */
Transactional.prototype.build = async function (settings) {
  const self = this;
  const omega = self.omega;
  const admin = self.admin;
  const ctx = self.ctx.forUser(soleRecipient(settings.to));

  // --- 1. Brand + sender ---
  const { brand, brandDomain, company } = prepare.resolveBrand(omega);
  const { from, groupId } = prepare.resolveSender(settings, brand, brandDomain, omega);
  const categories = prepare.buildCategories('transactional', brand.id, settings.categories);
  const signoff = prepare.resolveSignoff(settings?.data?.signoff);

  const templateName = resolveTemplateName(settings);

  // --- 2. Recipients ---
  let to = normalizeRecipients(settings.to);
  let cc = normalizeRecipients(settings.cc);
  let bcc = normalizeRecipients(settings.bcc);

  [to, cc, bcc] = await Promise.all([
    resolveRecipients(to, admin, ctx),
    resolveRecipients(cc, admin, ctx),
    resolveRecipients(bcc, admin, ctx),
  ]);

  // Extract user properties from primary recipient for template data
  const rawUserDoc = to[0]?._userDoc || {};
  const userProperties = new User(rawUserDoc).toJSON();
  delete userProperties.api;
  delete userProperties.connections;
  delete userProperties.activity;
  delete userProperties.affiliate;
  delete userProperties.attribution;
  delete userProperties.flags;

  // Clean internal markers
  for (const list of [to, cc, bcc]) {
    for (const entry of list) {
      delete entry._userDoc;
    }
  }

  const copy = settings.copy ?? true;

  if (copy) {
    cc.push({ email: brand.contact.email, name: brand.name });

    // Audit BCCs are per-brand config (brand.contact.carbonCopy). Unset = no audit
    // copies; the framework never inserts its own addresses into a brand's mail.
    for (const entry of powertools.arrayify(brand.contact.carbonCopy || [])) {
      if (!entry?.email) {
        throw errorWithCode('Each brand.contact.carbonCopy entry needs an email in config/omega.json5', 400);
      }

      bcc.push({ email: entry.email, name: entry.name || company.name || brand.name });
    }
  }

  ({ to, cc, bcc } = deduplicateRecipients(to, cc, bcc));

  for (const list of [to, cc, bcc]) {
    for (const entry of list) {
      if (!entry.name) {
        delete entry.name;
      }
    }
  }

  // Validate
  if (!to.length || !to[0].email) {
    throw errorWithCode('Parameter to is required with at least one email', 400);
  }

  const subject = settings.subject || settings?.data?.email?.subject || null;

  if (!subject) {
    throw errorWithCode('Parameter subject is required', 400);
  }

  const preview = settings.preview || settings?.data?.email?.preview || null;

  // --- 3. Template data + render ---
  const unsubscribeUrl = prepare.buildUnsubscribeUrl({
    email: to[0].email,
    groupId,
    template: templateName,
    websiteUrl: omega.project.websiteUrl,
    env: instanceEnv(omega),
  });

  // Render markdown content to HTML (if provided)
  const contentHtml = prepare.renderContent({
    content: settings?.data?.content?.message,
    html: settings?.data?.content?.html,
    trusted: settings.trustedContent,
  });

  let templateData = prepare.buildTemplateData({
    brand,
    company,
    subject,
    preview,
    contentHtml,
    signoff,
    unsubscribeUrl,
    categories,
    copy,
    callerData: {
      personalization: { email: to[0].email, name: to[0].name },
      user: userProperties,
      ...settings.data,
    },
  });

  // Process markdown in any remaining body fields that the caller set directly.
  // Goes through renderContent so this render honors the same trust decision as the
  // one above — a second html:true renderer here would reopen the escaped lane.
  if (templateData.content?.message && typeof templateData.content.message === 'string' && !templateData.content.message.startsWith('<')) {
    const message = prepare.renderContent({ content: templateData.content.message, trusted: settings.trustedContent });

    templateData = mergeValue(templateData, { content: { message } });
  }

  // Render through MJML template
  const utm = mailUtm(omega.config, {
    kind: 'transactional',
    name: powertools.arrayify(settings.categories)[0] || settings.sender || templateName,
    utm: settings.utm,
  });
  const rendered = await prepare.render({ brand, template: templateName, data: templateData, utm });

  // --- 4. Assemble SendGrid object ---
  const sendAt = prepare.normalizeSendAt(settings.sendAt);

  const email = {
    to,
    cc,
    bcc,
    from,
    replyTo: settings.replyTo || from.email,
    subject,
    content: [{ type: 'text/html', value: rendered.html }],
    categories,
    asm: { groupId },
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>` },
  };

  if (sendAt) {
    email.sendAt = sendAt;
  }

  // Raw HTML override — caller provides complete HTML, skip MJML. INTERNAL callers
  // only: the external lanes reject `html` through prepare.internalOnlyFieldFault()
  // before they ever reach here.
  if (settings.html) {
    email.content = [{ type: 'text/html', value: tagLinks(settings.html, utm) }];
  }

  return email;
};

/**
 * Build and send an email via SendGrid, or queue it if scheduled beyond the limit,
 * or record it in testing mode instead of delivering it.
 * Calls .build() internally — callers only need to pass raw settings.
 *
 * @param {object} settings - Email settings (to, cc, bcc, subject, template, etc.), with `record: false`
 *   for a mail that leaves no copy of itself in `emails`
 * @returns {{ status: 'sent'|'queued'|'captured', options?: object, response?: object }}
 * @throws {Error} With code 400 for validation errors, code 500 for send failures
 */
Transactional.prototype.send = async function (settings) {
  const self = this;
  const omega = self.omega;
  const admin = self.admin;
  const owner = soleRecipient(settings.to);
  const ctx = self.ctx.forUser(owner);

  const to = describeRecipients(settings.to);

  // Never the subject: it can open with the reader's name
  ctx.log(`Email.send(): to=${to}, template=${resolveTemplateName(settings)}, category=${powertools.arrayify(settings.categories)[0] || '(none)'}`);

  const email = await self.build(settings);

  ctx.debug('Email.send():', { to: email.to, subject: email.subject });

  // If scheduled beyond the limit, queue for later
  if (email.sendAt && email.sendAt >= moment().add(SEND_AT_LIMIT, 'hours').unix()) {
    await saveToEmailQueue({ settings, owner, sendAt: email.sendAt }, admin, ctx);

    return { status: 'queued', options: email, response: null };
  }

  // Testing-mode capture: the ONE seam that stands in for SendGrid, so no caller gates
  // itself. It sits PAST build(), so a broken email fails a test; extended mode still
  // delivers. The audit trail and the analytics event belong to a delivery, so a
  // capture writes neither.
  if (isCapturing(ctx)) {
    const record = recordCaptured(omega, {
      to: email.to,
      template: resolveTemplateName(settings),
      subject: email.subject,
      html: email.content[0]?.value,
      sendAt: email.sendAt || null,
    });

    ctx.log(`Email.send(): captured (testing mode): to=${to}, template=${record.template}`);

    return { status: 'captured', options: email, response: null };
  }

  // Initialize SendGrid: its SDK loads for a real send alone, never a captured one
  const sendgrid = omega.require('@sendgrid/mail');
  sendgrid.setApiKey(omega.env.get('SENDGRID_API_KEY'));
  // Its SDK waits for ever by itself, and whoever sends a mail waits for it
  sendgrid.client.setDefaultRequest('timeout', SENDGRID_TIMEOUT_MS);

  // Send via SendGrid
  const send = await sendgrid.send(email).catch(e => e);

  if (send instanceof Error) {
    // SendGrid's own `errors` array is the diagnostic. A network-level failure rejects
    // with the raw axios error instead, whose `config` echoes the request (headers and
    // all, the API key included), so the fallback is the message, never the error whole.
    // It is filtered, since a refusal can quote the address it refused.
    const details = redactTextForLog(JSON.stringify(send?.response?.body?.errors || send?.response?.body || send.message));
    ctx.error('Email send failed:', details);
    throw errorWithCode(`Failed to send email: ${details}`, 500);
  }

  const messageId = send[0].headers['x-message-id'];
  ctx.log('Email send succeeded:', messageId, send);

  if (settings.record !== false) {
    await saveAuditTrail({ email, owner, messageId }, admin, ctx);
  }

  if (ctx.analytics) {
    ctx.analytics.event('admin/emails', { status: 'sent' });
  }

  return { status: 'sent', options: email, response: send };
};

// --- Templates ---

/**
 * The template that actually renders these settings.
 *
 * Its own function because build() renders through it and the testing-mode capture
 * records it, so the two always name the same template.
 *
 * @param {object} settings - Email settings
 * @returns {string} The resolved template name
 */
function resolveTemplateName(settings) {
  return settings.template || 'card';
}

// --- Recipients (transactional-only) ---

function normalizeRecipients(input) {
  if (!input) {
    return [];
  }

  const items = Array.isArray(input) ? input : [input];
  const result = [];

  for (const item of items) {
    if (!item) {
      continue;
    }

    if (typeof item === 'string') {
      if (item.includes('@')) {
        result.push({ email: item });
      } else {
        result.push({ _uid: item });
      }
    } else if (typeof item === 'object' && item.auth?.email) {
      result.push({
        email: item.auth.email,
        name: mailName(item.personal?.name?.first),
        _userDoc: item,
      });
    } else if (typeof item === 'object' && item.email) {
      result.push({ email: item.email, ...(item.name && { name: item.name }) });
    }
  }

  return result;
}

/**
 * Render recipients for a LOG line: a user by uid, everybody else as a count. Never an
 * address, and never the object itself: `to` can be a whole user document, which carries
 * api.privateKey.
 *
 * @param {*} input - Whatever the caller passed as to/cc/bcc
 * @returns {string} e.g. `uid:abc, 2 addresses`, or '(none)'
 */
function describeRecipients(input) {
  const recipients = recipientAccounts(input);
  const described = recipients.filter(Boolean).map((uid) => `uid:${uid}`);
  const addresses = recipients.length - described.length;

  if (addresses) {
    described.push(`${addresses} ${addresses === 1 ? 'address' : 'addresses'}`);
  }

  return described.length ? described.join(', ') : '(none)';
}

// The account of each recipient, null for one known by an address alone
function recipientAccounts(input) {
  return normalizeRecipients(input).map((entry) => entry._uid || entry._userDoc?.auth?.uid || null);
}

// The account a mail goes to when it goes to one alone: its lines name it, and its record is theirs
function soleRecipient(input) {
  const accounts = recipientAccounts(input);

  return accounts.length === 1 ? accounts[0] : null;
}

/**
 * What the queue keeps of `to`, `cc` or `bcc`: of an account its uid alone, since its record holds
 * its keys, and the mailer looks it up when the mail is due. Anybody else stays as they were given.
 */
function queuedRecipients(input) {
  const kept = (item) => {
    if (!item?.auth) {
      return item;
    }

    return item.auth.uid || _.omit(normalizeRecipients(item)[0], '_userDoc');
  };

  return Array.isArray(input) ? input.map(kept) : kept(input);
}

/** Each recipient with their address, in the order given: the first one is whom the mail speaks to. */
async function resolveRecipients(recipients, admin, ctx) {
  const resolved = await Promise.all(recipients.map((entry) => (
    entry._uid ? accountRecipient(entry._uid, admin, ctx) : entry)));

  return resolved.filter(Boolean);
}

/**
 * The recipient an account is, null for one that is gone or has no address.
 * @throws {Error} A 503 when the lookup failed, so a mail of the queue is tried again
 */
async function accountRecipient(uid, admin, ctx) {
  const snapshot = await lookUp(() => admin.firestore().doc(`users/${uid}`).get()).catch((e) => {
    ctx.error(`resolveRecipients(): Failed to fetch user ${uid}`, e.cause);
    throw e;
  });
  const account = snapshot.data();

  if (!account?.auth?.email) {
    ctx.warn(`resolveRecipients(): User ${uid} ${account ? 'has no email' : 'not found'}, skipping`);
    return null;
  }

  return {
    email: account.auth.email,
    name: mailName(account.personal?.name?.first),
    _userDoc: account,
  };
}

function deduplicateRecipients(to, cc, bcc) {
  const dedup = (arr) => {
    const seen = new Set();

    return arr.filter(r => {
      if (!r.email || typeof r.email !== 'string') {
        return false;
      }

      const key = r.email.toLowerCase();

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
  };

  to = dedup(to);

  const toEmails = new Set(to.map(r => r.email.toLowerCase()));
  cc = dedup(cc).filter(r => !toEmails.has(r.email.toLowerCase()));

  const toCcEmails = new Set([...toEmails, ...cc.map(r => r.email.toLowerCase())]);
  bcc = dedup(bcc).filter(r => !toCcEmails.has(r.email.toLowerCase()));

  return { to, cc, bcc };
}

// --- Scheduling + persistence ---

async function saveToEmailQueue({ settings, owner, sendAt }, admin, ctx) {
  const emailId = pushid();
  const recipients = _.mapValues(_.pick(settings, ['to', 'cc', 'bcc']), queuedRecipients);

  const settingsCloned = _.cloneDeepWith({ ...settings, ...recipients }, (value) => {
    if (typeof value === 'undefined') {
      return null;
    }
  });

  ctx.log(`saveToEmailQueue(): Saving ${emailId}, sendAt=${sendAt}`);

  // A write that fails is a send that failed, so it reaches the caller
  await admin.firestore().doc(`emails-queue/${emailId}`).set({
    owner,
    settings: settingsCloned,
    sendAt,
    metadata: { created: ctx.meta.startTime },
  });

  ctx.log(`saveToEmailQueue(): Success ${emailId}`);
}

/**
 * Keep what was sent, but for the blind copies: the copy of a person's data holds this record.
 * It never rejects: the mail is out all the same.
 */
async function saveAuditTrail({ email, owner, messageId }, admin, ctx) {
  const emailCloned = _.cloneDeepWith(_.omit(email, 'bcc'), (value) => {
    if (typeof value === 'undefined') {
      return null;
    }
  });

  await admin.firestore().doc(`emails/${messageId}`)
    .set({
      id: messageId,
      owner,
      request: emailCloned,
      body: { html: '', text: '' },
      metadata: { created: ctx.meta.startTime },
    })
    .then(() => ctx.log(`Audit trail saved: ${messageId}`))
    .catch(e => ctx.error(`Audit trail failed: ${messageId}`, e));
}

// The job of the queued mails names a mail's readers in the same words, and asks whether it has any
Transactional.describeRecipients = describeRecipients;
Transactional.hasRecipients = (input) => normalizeRecipients(input).length > 0;

module.exports = Transactional;
