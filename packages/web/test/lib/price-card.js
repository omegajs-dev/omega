/** `priceCard(html, name)`: what one plan's or product's price card reads, on /pricing and on the home page alike. */
const cheerio = require('cheerio');

/**
 * @param {string} html - a page, or the band of cards alone
 * @param {string} name - the card's, as its heading writes it
 * @returns {object} `sign`, `amount` and `billing`, the words at rest, and `sides`: what the billing toggle
 *   writes on each of its sides into the `amount`, the `billing` line and the price `perUnit`
 */
function priceCard(html, name) {
  const $ = cheerio.load(html);
  const $card = $('.omega-price-card').filter((index, card) => $(card).find('.omega-price-card__name').text().trim() === name);
  const words = (part) => $card.find(part).text().replace(/\s+/g, ' ').trim();
  const sides = (part) => ['monthly', 'annually'].map((side) => $card.find(part).attr(`data-${side}`));

  return {
    sign: words('.omega-price-card__currency'),
    amount: words('.omega-price-card__amount'),
    billing: words('.omega-price-card__billing'),
    sides: { amount: sides('.amount'), billing: sides('.billing-info'), perUnit: sides('.price-per-unit') },
  };
}

module.exports = { priceCard };
