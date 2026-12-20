/**
 * Unified template registry — all email templates in one place.
 *
 * Two resolve functions because the two systems have different input shapes:
 *   - resolveEmailTemplate('card')        → card/plain/order/feedback (used by renderEmail)
 *   - resolveNewsletterTemplate('clean')   → clean/editorial/field-report (used by renderNewsletter)
 * An unknown name throws where it is resolved, never renders as another template.
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

/** A registry's names as a reader lists them: `a, b or c`. */
function namesOf(registry) {
  const names = Object.keys(registry);
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

// --- Email templates (transactional + marketing) ---
const card = require('./card.js');
const plain = require('./plain.js');
const order = require('./order.js');
const feedback = require('./feedback.js');

const EMAIL_TEMPLATES = { card, plain, order, feedback };

function resolveEmailTemplate(name) {
  const resolved = EMAIL_TEMPLATES[name];
  if (!resolved) {
    throw errorWithCode(`Unknown email template "${name}": use ${namesOf(EMAIL_TEMPLATES)}`, 400);
  }
  return resolved;
}

// --- Newsletter templates ---
const clean = require('./clean.js');
const editorial = require('./editorial');
const fieldReport = require('./field-report');

const NEWSLETTER_TEMPLATES = { clean, editorial, 'field-report': fieldReport };

function resolveNewsletterTemplate(name) {
  const resolved = NEWSLETTER_TEMPLATES[name];
  if (!resolved) {
    throw errorWithCode(`Unknown newsletter template "${name}": use ${namesOf(NEWSLETTER_TEMPLATES)}`, 400);
  }
  return resolved;
}

function listNewsletterTemplates() {
  return Object.values(NEWSLETTER_TEMPLATES).map((t) => t.meta);
}

module.exports = {
  EMAIL_TEMPLATES,
  NEWSLETTER_TEMPLATES,
  resolveEmailTemplate,
  resolveNewsletterTemplate,
  listNewsletterTemplates,
};
