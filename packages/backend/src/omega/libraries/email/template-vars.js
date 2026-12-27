/**
 * The names in braces a campaign's settings may hold, `{brand.name}` or `{date.month}`,
 * and the values they are filled with. The campaign send, the newsletter generator and the
 * `utm_` values of every mail all fill them in here (docs/backend/marketing-campaigns.md).
 */
const { template } = require('node-powertools');
const { mapStrings } = require('@omega.js/config/map-strings');

const discountCodes = require('../payment/discount-codes.js');

const SEASONS = {
  0: 'Winter', 1: 'Winter', 2: 'Spring', 3: 'Spring', 4: 'Spring', 5: 'Summer',
  6: 'Summer', 7: 'Summer', 8: 'Fall', 9: 'Fall', 10: 'Fall', 11: 'Winter',
};

const HOLIDAYS = {
  0: 'New Year', 1: 'Valentine\'s Day', 2: 'Spring', 3: 'Spring',
  4: 'Memorial Day', 5: 'Summer', 6: 'Independence Day', 7: 'Back to School',
  8: 'Labor Day', 9: 'Halloween', 10: 'Black Friday', 11: 'Christmas',
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * A campaign's settings with every name in braces filled in, at any depth.
 *
 * @param {object} [settings] - The campaign's settings, never written to
 * @param {object} [brand]
 * @param {object} [more] - Further groups of names, `{ mail: { name: 'Digest' } }` for `{mail.name}`
 * @returns {object} The copy; a name with no value is left out of its text
 */
function resolveTemplateVars(settings, brand, more) {
  const context = { ...buildTemplateContext(brand, settings), ...more };

  return mapStrings(settings, (text) => {
    if (!text.includes('{')) {
      return text;
    }

    const resolved = template(text, context);
    return resolved.replace(/\bnull\b|\bundefined\b/g, '').replace(/[^\S\n]{2,}/g, ' ').trim();
  });
}

function buildTemplateContext(brand, settings) {
  const now = new Date();
  const month = now.getUTCMonth();

  const discountCode = settings?.data?.content?.discountCode || settings?.discountCode;
  const discount = discountCode
    ? discountCodes.validate(discountCode)
    : { code: '', percent: '' };

  return {
    brand: brand || {},
    season: { name: SEASONS[month] },
    holiday: { name: HOLIDAYS[month] },
    date: {
      month: MONTH_NAMES[month],
      year: String(now.getUTCFullYear()),
      full: now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
    },
    discount: {
      code: discount.code || '',
      percent: discount.percent || '',
    },
  };
}

module.exports = { resolveTemplateVars };
