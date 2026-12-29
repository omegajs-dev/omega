/**
 * The comparison matrix reads a catalog value the way the plan cards do.
 *
 * A truthy non-`true` cell ("Included") is a YES with a label: the check icon
 * plus the value, the shape the cards render. `true` is icon-only, falsy is the
 * x icon.
 *
 * A feature is DEFINED once in the top-level `features` catalog and each product
 * names only its VALUE, so the cell kinds are a perk string, a counted number,
 * the `-1` unlimited sentinel, a bare `true`, and a feature a tier does not name.
 */
const assert = require('node:assert/strict');
const { describe, test, before } = require('@omega.js/web/test');

const { buildWith: sharedBuildWith, miniData } = require('../../lib/build.js');

const buildWith = (siteData) => sharedBuildWith(siteData, {}, 'pricing-matrix-test');

// The one home of what each feature IS — and the row order the matrix renders.
const FEATURES = {
  exports: { name: 'Exports' },
  seats: { name: 'Seats', usage: {} },
  support: { name: 'Priority support' },
};

// One catalog carrying every cell shape: a labelled string ("Included", the
// reported one), a number, the -1 unlimited sentinel, a bare `true`, and a
// feature the lowest tier genuinely lacks.
const CATALOG = {
  currency: 'USD',
  products: [
    {
      id: 'basic',
      name: 'Basic',
      type: 'subscription',
      features: { exports: 'Included', seats: 1000 },
    },
    {
      id: 'premium',
      name: 'Premium',
      type: 'subscription',
      unitAmount: { monthly: 999 },
      features: { exports: 'Included', seats: -1, support: true },
    },
  ],
};

/**
 * One matrix row's markup, by the feature name in its row header.
 * @param {string} html - the rendered /pricing page
 * @param {string} name - the feature name
 * @returns {string} everything from that row's `<tr>` to its `</tr>`
 */
function row(html, name) {
  const at = html.indexOf(name, html.indexOf('<caption>Compare features</caption>'));
  assert.ok(at > -1, `${name} has a row in the matrix`);
  const start = html.lastIndexOf('<tr', at);
  return html.slice(start, html.indexOf('</tr>', at));
}

let page;

describe('pricing-matrix-cells', () => {
  before(async () => {
    page = await buildWith({ ...miniData, features: FEATURES, payment: CATALOG }).then((pages) => pages.get('/pricing'));
  });

  test('a string cell is a YES with a label: check icon plus the value', () => {
    const exports = row(page, 'Exports');

    assert.strictEqual((exports.match(/omega-compare__yes/g) || []).length, 2, 'both plans draw the check');
    assert.strictEqual((exports.match(/omega-compare__no/g) || []).length, 0, 'and neither draws the x');
    assert.strictEqual((exports.match(/<span class="omega-compare__label">Included<\/span>/g) || []).length, 2, 'the catalog word rides the check as its label, the way the plan cards render it');
  });

  test('a number cell keeps its formatting, and the unlimited sentinel keeps its word', () => {
    const seats = row(page, 'Seats');

    assert.ok(seats.includes('<span class="omega-compare__label">1,000</span>'), 'omega_commaify still formats the number');
    assert.ok(seats.includes('<span class="omega-compare__label">Unlimited</span>'), 'and -1 renders as the Unlimited label, a value like any other');
    assert.strictEqual((seats.match(/omega-compare__yes/g) || []).length, 2, 'both cells are a yes');
  });

  test('`true` stays icon-only and a missing feature stays the x icon', () => {
    const support = row(page, 'Priority support');

    assert.strictEqual((support.match(/omega-compare__yes/g) || []).length, 1, 'premium declares it');
    assert.strictEqual((support.match(/omega-compare__no/g) || []).length, 1, 'basic genuinely lacks it');
    assert.ok(!support.includes('omega-compare__label'), 'a bare true carries no label: the icon says it');
  });

  test('the two surfaces agree on one catalog value', () => {
    // The whole point: the cards print "Included" beside their check and so does
    // the matrix, off the same value: one definition in the catalog, one value
    // per product, no second key.
    assert.ok(page.includes('omega-price-card__features'), 'the plan cards rendered');
    assert.ok((page.match(/Included/g) || []).length >= 4, 'the word lands on both surfaces, per plan');
  });
});
