/**
 * What a page says to somebody who wants to delete their account while a payment service still
 * charges for their plan. It stands twice: `STILL_CHARGED` is the one /agree says, read out of
 * `core/js/libs/auth/delete-account.js`, and `noticeSentence()` the one in the account page's markup.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ACCOUNT_LAYOUT } = require('./account-markup.js');
const { CORE_DIR } = require('./web-target.js');

const FORM = fs.readFileSync(path.join(CORE_DIR, 'js', 'libs', 'auth', 'delete-account.js'), 'utf8');

const [, STILL_CHARGED] = FORM.match(/^const STILL_CHARGED = '(.+)';$/m);

/** The notice's sentence as it stands in the layout, without the link behind it. */
const noticeSentence = () => fs.readFileSync(ACCOUNT_LAYOUT, 'utf8').match(/id="delete-plan-notice"[^]*?<p[^>]*>([^<]+)</)[1].trim();

module.exports = { STILL_CHARGED, noticeSentence };
