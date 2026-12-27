/**
 * The utm vocabulary: the values a link carries, and the names a brand's `utm` setting may
 * hold in braces. It loads no other module, so a web page can bundle it alone.
 */

// The utm tags, as a URL carries them
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

// The names a value of `marketing.utm` may hold in braces. None gives anything of the reader.
const UTM_NAMES = ['mail.name', 'mail.type', 'brand.id', 'brand.name', 'date.month', 'date.year', 'season.name', 'holiday.name'];

module.exports = { UTM_KEYS, UTM_NAMES };
