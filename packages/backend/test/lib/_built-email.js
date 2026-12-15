/**
 * A transactional email built by the real mailer on a real instance of the
 * bundled fixture (_boot-omega.js): its brand and its SendGrid groups, unless the
 * case edits the config. Nothing is sent. `_`-prefixed: a helper, never a suite.
 */
const Context = require('../../dist/omega/context.js');
const { bootOmega } = require('./_boot-omega.js');

/**
 * Build one email.
 * @param {object} settings - What a caller hands the mailer, over a recipient and the card template
 * @param {function(object): void} [edit] - Changes the instance's config in place, before the build
 * @returns {Promise<object>} The email SendGrid would get
 */
async function buildEmail(settings, edit = () => {}) {
  const omega = bootOmega();

  edit(omega.config);

  return new Context(omega).email.build({ to: 'user@test.dev', template: 'card', ...settings });
}

/** buildEmail's body, as the recipient gets it. */
async function builtHtml(settings) {
  return (await buildEmail(settings)).content[0].value;
}

module.exports = { buildEmail, builtHtml };
