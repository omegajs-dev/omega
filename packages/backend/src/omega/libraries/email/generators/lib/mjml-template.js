/**
 * MJML newsletter template — turns a structured newsletter into email-safe HTML.
 *
 * Dispatches by `newsletterConfig.template` into one of the layouts in
 * `./templates/` and compiles the resulting MJML to HTML.
 *
 * Templates are pure builders — they take the structured data + theme tokens
 * and return MJML. This file owns the compilation, UTM tagging, and brand
 * resolution that's identical across templates.
 */
const { resolveNewsletterTemplate, resolveEmailTemplate } = require('./templates/index.js');
const { formatAddress } = require('./templates/newsletter-shared.js');
const { emailTheme } = require('./email-theme.js');
const { tagLinks } = require('../../utm');

const DEFAULT_TEMPLATE = 'clean';

/**
 * Render the newsletter to email-safe HTML.
 * @param {object} args
 * @param {object} args.brand - { name, id, url, color, address }
 * @param {object} args.newsletterConfig - marketing.newsletter.content (theme, template, ...)
 * @param {object} args.structure - Output from structure.js
 * @param {string[]} args.imagePaths - One entry per section (URL or local path)
 * @param {string} [args.campaign] - The links' utm_campaign; `args.utm`, the campaign's own utm_ values, wins
 * @param {string} [args.template] - Template override (otherwise newsletterConfig.template)
 * @param {Array<object>} [args.sponsorships] - Brand-owned sponsorship promos to inject (merged with config)
 * @returns {Promise<{mjml: string, html: string, template: string, errors: object[]}>}
 */
async function renderNewsletter({ brand, newsletterConfig, structure, imagePaths, campaign, utm, template, sponsorships }) {
  const theme = emailTheme({ brand, newsletterConfig });
  const brandName = brand?.name || 'Newsletter';
  const brandUrl = brand?.url || '#';
  const brandId = brand?.id || '';
  const brandAddress = formatAddress(brand?.address);

  const templateName = template || newsletterConfig?.template || DEFAULT_TEMPLATE;
  const builder = resolveNewsletterTemplate(templateName);

  // Resolve sponsorships: per-call override beats per-campaign beats config defaults
  const resolvedSponsorships = Array.isArray(sponsorships) && sponsorships.length
    ? sponsorships
    : (newsletterConfig?.sponsorships || []);

  const mjmlString = builder.build({
    structure,
    imagePaths,
    theme,
    brandName,
    brandUrl,
    brandAddress,
    sponsorships: resolvedSponsorships,
    now: new Date(),
  });

  // Heavy: more than half of what the backend loads, and only a drawn mail needs it
  const mjml = require('mjml');
  const compiled = await mjml(mjmlString, { validationLevel: 'soft' });

  if (compiled.errors?.length) {
    // Soft — log but don't throw. MJML often emits warnings that don't affect output.
    // eslint-disable-next-line no-console
    console.warn('MJML compilation warnings:', compiled.errors.map((e) => e.message));
  }

  const html = tagLinks(compiled.html, {
    brandId,
    campaign: campaign || 'newsletter',
    type: 'marketing',
    utm,
  });

  return { mjml: mjmlString, html, template: templateName, errors: compiled.errors || [] };
}

/**
 * Render a campaign/transactional email to email-safe HTML.
 * Uses the campaign template registry (card, plain, order, feedback).
 *
 * @param {object} args
 * @param {object} args.brand - { id, color }: what the links are tagged with, and the color the mail is drawn in
 * @param {string} args.template - Template name ('card', 'plain', 'order', 'feedback')
 * @param {object} args.data - Full data object (brand, user, content, signoff, email, etc.)
 * @param {object} [args.utmOptions] - tagLinks()'s options, the ones the mail's text was tagged with ({ campaign, type, utm })
 * @returns {Promise<{mjml: string, html: string, template: string, errors: object[]}>}
 */
async function renderEmail({ brand, template, data, utmOptions }) {
  const templateName = template || 'card';
  const builder = resolveEmailTemplate(templateName);

  const mjmlString = builder.build({ data, theme: emailTheme({ brand }), templateName });

  // Heavy: more than half of what the backend loads, and only a drawn mail needs it
  const mjml = require('mjml');
  const compiled = await mjml(mjmlString, { validationLevel: 'soft' });

  if (compiled.errors?.length) {
    console.warn('MJML compilation warnings:', compiled.errors.map((e) => e.message));
  }

  let html = tagLinks(compiled.html, {
    brandId: brand?.id || '',
    campaign: utmOptions?.campaign || templateName,
    type: utmOptions?.type || 'transactional',
    utm: utmOptions?.utm,
  });

  // Wrap the body content with id="email-content" (matches legacy SendGrid template convention)
  html = html.replace(/(<body[^>]*>)/, '$1<div id="email-content">').replace(/<\/body>/, '</div></body>');

  return { mjml: mjmlString, html, template: templateName, errors: compiled.errors || [] };
}

module.exports = { renderNewsletter, renderEmail };
