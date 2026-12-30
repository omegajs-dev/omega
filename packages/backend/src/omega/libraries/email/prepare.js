/**
 * Shared email preparation — normalizes inputs for both transactional and marketing paths.
 *
 * Both paths need the same "email envelope": brand (with sanitized images), sender (from + ASM group),
 * content (markdown→HTML or pre-rendered HTML), signoff defaults, categories, and unsubscribe URL.
 * This module builds that envelope once so the callers just do their path-specific work
 * (transactional: recipients + SendGrid Mail Send; marketing: audience targeting + Single Send).
 *
 * Used by: transactional/index.js, marketing/index.js, routes/marketing/campaigns/utils.js
 */
const crypto = require('crypto');
const _ = require('lodash');
const moment = require('moment');
const MarkdownIt = require('markdown-it');
const powertools = require('node-powertools');
const uuid = require('uuid');
const { mergeValue } = require('@omega.js/config/merge');

// A send time past this is a millisecond count: as seconds it would be after 2100
const LAST_SECOND_BEFORE_2100 = 4102444800;

// Two renderers, one trust decision. UNTRUSTED is the default, raw HTML disabled, so
// a `<script>` smuggled into the markdown renders as inert text. TRUSTED is opt-in
// (`trusted: true`) for first-party callers that author their own markup, and they
// must escape any third-party value they interpolate (escapeHtml).
const mdUntrusted = new MarkdownIt({ html: false, breaks: true, linkify: true });
const mdTrusted = new MarkdownIt({ html: true, breaks: true, linkify: true });

const {
  GROUP_KEYS,
  DEFAULT_GROUP_KEY,
  SENDERS,
  senderFrom,
  TEST_ADDRESS,
  segmentOf,
  sanitizeImagesForEmail,
  encode,
} = require('./constants.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { envReader } = require('../env.js');
const { renderEmail } = require('./generators/lib/mjml-template.js');

/**
 * The brand's own mail address, as its config spells it.
 *
 * @param {object} omega
 * @returns {string}
 * @throws {Error} a coded 400 naming the key a brand without one lacks
 */
function contactAddress(omega) {
  const address = omega.config?.brand?.contact?.email;

  if (!address) {
    throw errorWithCode('Missing brand.contact.email in config/omega.json5', 400);
  }

  return address;
}

/**
 * Where a test campaign goes: the brand's own address, and on a test run a made-up one.
 *
 * @param {object} omega
 * @returns {string} The address in small letters, as the test group holds it
 * @throws {Error} contactAddress()'s, off a test run
 */
function testAddress(omega) {
  if (omega.isTesting()) {
    return TEST_ADDRESS;
  }

  // A brand with none is refused here, so the test group is there to read
  contactAddress(omega);

  return segmentOf('test_admin', omega.config).conditions[0].value;
}

/**
 * Resolve brand data with email-safe images (SVG→PNG), plus the RESOLVED
 * company the footer credits:
 * the loader fills `company` from the brand's `company: { id }`, and a brand
 * with no company resolves to its own name and url, so the footer needs no
 * fallback of its own.
 *
 * @param {object} omega
 * @returns {{ brand: object, brandDomain: string, company: object }}
 */
function resolveBrand(omega) {
  const raw = omega.config?.brand;

  if (!raw) {
    throw errorWithCode('Missing brand configuration in config/omega.json5', 400);
  }

  const brand = _.cloneDeep(raw);
  brand.images = sanitizeImagesForEmail(brand.images || {}, brand.url);

  const brandDomain = contactAddress(omega).split('@')[1];

  const company = _.cloneDeep(omega.config?.company || {});
  company.images = sanitizeImagesForEmail(company.images || {}, company.url || brand.url);

  return { brand, brandDomain, company };
}

/**
 * Resolve an unsubscribe-group KEY to this account's ASM group id.
 *
 * The ids belong to the brand's own SendGrid account, so config is their one home,
 * written back by the manager's campaigns service. A missing one fails loudly here
 * instead of attaching another account's group to a real send.
 *
 * @param {string} key - A GROUP_KEYS key
 * @param {object} omega
 * @returns {number} The account's ASM group id
 */
function resolveGroupId(key, omega) {
  const groupId = omega?.config?.marketing?.campaigns?.providers?.sendgrid?.groups?.[key];

  if (groupId == null) {
    throw errorWithCode(
      `Missing unsubscribe group id for "${key}" — set marketing.campaigns.providers.sendgrid.groups.${key} in config/omega.json5 by running the manage walk (the campaigns service provisions the SendGrid groups and writes their ids)`,
      400,
    );
  }

  return groupId;
}

/**
 * Resolve sender (from address + ASM group) from a sender category key.
 * @param {object} options
 * @param {string} [options.sender] - Sender category key ('orders', 'hello', 'marketing', etc.)
 * @param {object} [options.from] - Explicit from override
 * @param {number|string} [options.group] - Explicit override: a GROUP_KEYS key
 *   (resolved from config) or a raw ASM group id (used as-is)
 * @param {object} brand - Resolved brand object
 * @param {string} brandDomain - Brand email domain
 * @param {object} omega - Carries the account's group ids in config
 * @returns {{ from: object, groupId: number }}
 */
function resolveSender({ sender, from, group }, brand, brandDomain, omega) {
  const senderConfig = SENDERS[sender] || null;

  const resolvedFrom = from
    || senderFrom(sender, { brandName: brand.name || '', domain: brandDomain })
    || { email: brand.contact.email, name: brand.name };

  const groupId = group != null
    ? (GROUP_KEYS.includes(group) ? resolveGroupId(group, omega) : group)
    : resolveGroupId(senderConfig ? senderConfig.group : DEFAULT_GROUP_KEY, omega);

  return { from: resolvedFrom, groupId };
}

/**
 * Render content to HTML. Accepts markdown OR pre-rendered HTML. Its links get no `utm_` value
 * here: one campaign's text can go out as two kinds of mail, so the finished mail is tagged.
 *
 * @param {object} options
 * @param {string} [options.content] - Markdown, the lane untrusted content arrives on: raw
 *   HTML is DISABLED unless `trusted` is set
 * @param {string} [options.html] - Pre-rendered HTML (skips markdown); never untrusted input
 * @param {boolean} [options.trusted] - Allow raw HTML inside `content`: first-party callers only
 * @returns {string} Email-safe HTML
 */
function renderContent({ content, html, trusted }) {
  if (html || !content) {
    return html || '';
  }

  return (trusted ? mdTrusted : mdUntrusted).render(content);
}

// The send/campaign fields that hand the renderer raw HTML, or the trust to render
// it. Each one is a real first-party lane AND a complete bypass of the escaped lane,
// so no caller arriving over the API, the admin/MCP lane included, may set any.
const INTERNAL_ONLY_SEND_FIELDS = [
  { path: 'data.content.html', what: 'the raw-HTML body passthrough' },
  { path: 'html', what: 'the top-level raw-HTML override that replaces the rendered MJML body' },
  { path: 'contentHtml', what: 'the pre-rendered campaign HTML the newsletter generator hands over' },
  { path: 'trustedContent', what: 'the flag that renders raw HTML inside the body' },
];

/**
 * The internal-only-field fault for a caller-facing lane, or null when clean.
 *
 * Every external email lane, an admin-authenticated AI on the MCP tools included,
 * checks its raw settings through here BEFORE handing them to the library: each of
 * these fields lands in the inbox as live markup. Internal callers don't call it.
 *
 * @param {object} [settings] - Caller-supplied send/campaign settings
 * @returns {?Error} A coded-400 permanent fault, or null when every field is absent
 */
function internalOnlyFieldFault(settings) {
  const found = INTERNAL_ONLY_SEND_FIELDS.find((field) => _.has(settings, field.path));

  if (!found) {
    return null;
  }

  return errorWithCode(
    `Parameter ${found.path} is internal-caller only — ${found.what} is not accepted over the API. Send markdown in data.content.message instead.`,
    400,
  );
}

/**
 * Build signoff defaults: the team signoff unless the caller passed its own,
 * which passes through untouched.
 *
 * @param {object} [signoff] - Caller-provided signoff (or empty)
 * @returns {object} Complete signoff object
 */
function resolveSignoff(signoff) {
  return { type: 'team', ...signoff };
}

/**
 * Build categories array with type prefix + brand ID.
 *
 * @param {string} type - 'transactional' or 'marketing'
 * @param {string} brandId
 * @param {string[]} [extra] - Additional categories from caller
 * @returns {string[]}
 */
function buildCategories(type, brandId, extra) {
  return _.uniq([
    type,
    brandId,
    ...powertools.arrayify(extra),
  ].filter(Boolean));
}

/**
 * A send time as the unix second it is due, the one reading every send path takes.
 * Accepts a unix second, a millisecond count (any number past 2100 as seconds), either
 * as a digit string too, or an ISO 8601 string, where one with no offset is UTC. Any
 * other string throws, never read as a guessed date.
 *
 * @param {number|string|Date} [sendAt]
 * @returns {number|null} null for none or 'now': send now
 * @throws {Error} a coded 400 naming a send time it cannot read
 */
function normalizeSendAt(sendAt) {
  if (!sendAt || sendAt === 'now') {
    return null;
  }

  if (typeof sendAt === 'number') {
    return sendAt > LAST_SECOND_BEFORE_2100 ? Math.floor(sendAt / 1000) : sendAt;
  }

  if (/^\d+$/.test(sendAt)) {
    return normalizeSendAt(Number(sendAt));
  }

  const parsed = moment.utc(sendAt, moment.ISO_8601, true);

  if (!parsed.isValid()) {
    throw errorWithCode(`Unreadable send time "${sendAt}": give a unix second, a millisecond count or an ISO 8601 string`, 400);
  }

  return parsed.unix();
}

/**
 * Build an HMAC-signed unsubscribe URL for transactional emails.
 *
 * @param {object} options
 * @param {string} options.email - Recipient email
 * @param {number} options.groupId - ASM group ID
 * @param {string} options.template - Template name
 * @param {string} options.websiteUrl - Brand website URL
 * @param {object} [options.env] - The env object the signing key is read from (default `process.env`)
 * @returns {string}
 */
function buildUnsubscribeUrl({ email, groupId, template, websiteUrl, env }) {
  const sig = crypto.createHmac('sha256', envReader({ env }).require('UNSUBSCRIBE_HMAC_KEY'))
    .update(email.toLowerCase())
    .digest('hex');

  return `${websiteUrl}/portal/email-preferences?email=${encode(email)}&asmId=${encode(groupId)}&template=${encode(template)}&sig=${sig}`;
}

/**
 * Build the full template data tree for MJML rendering: system defaults, caller data on top.
 * @param {object} options
 * @param {object} options.brand - Resolved brand object; `options.company` is the resolved company
 * @param {string} options.subject - `options.preview` is the preheader text
 * @param {string} [options.contentHtml] - Rendered HTML body
 * @param {object} [options.signoff] - Resolved signoff
 * @param {string} [options.unsubscribeUrl] - Defaults to the brand's email-preferences page
 * @param {boolean} [options.copy] - Whether it is carbon-copied (default true); beside `options.categories`
 * @param {object} [options.callerData] - Additional data from the caller (order, user, etc.)
 * @returns {object} Complete template data tree
 */
function buildTemplateData({
  brand,
  company,
  subject,
  preview,
  contentHtml,
  signoff,
  unsubscribeUrl,
  categories,
  copy,
  callerData,
}) {
  const defaults = {
    email: {
      id: uuid.v4(),
      subject,
      preview: preview || null,
      unsubscribeUrl: unsubscribeUrl || `${brand.url}/portal/email-preferences`,
      categories,
      footer: { text: null },
      carbonCopy: copy ?? true,
    },
    signoff,
    brand,
    // The RESOLVED company: the footer's wordmark and credit line
    company: company || {},
  };

  // The caller's data over the defaults: any field, and custom data (order, body, user, etc.)
  const data = mergeValue(defaults, callerData || {});

  // The rendered HTML over both: it replaces the raw markdown it was rendered from
  return contentHtml ? mergeValue(data, { content: { message: contentHtml } }) : data;
}

/**
 * Render template data through MJML and return compiled HTML.
 *
 * @param {object} options
 * @param {object} options.brand - Resolved brand
 * @param {string} options.template - Template name ('card', 'plain', 'order', etc.)
 * @param {object} options.data - Complete template data tree
 * @param {object} [options.utm] - The values its links get, mailUtm()'s answer
 * @returns {Promise<{ html: string, mjml: string, errors: object[] }>}
 */
async function render({ brand, template, data, utm }) {
  return renderEmail({ brand, template: template || 'card', data, utm });
}

module.exports = {
  contactAddress,
  testAddress,
  resolveBrand,
  resolveSender,
  renderContent,
  internalOnlyFieldFault,
  resolveSignoff,
  buildCategories,
  normalizeSendAt,
  buildUnsubscribeUrl,
  buildTemplateData,
  render,
};
