/**
 * Unit tests for the `utm` section of @omega.js/config: the utm_ values omega puts on
 * the links of a brand's mails. It has one name and one shape at four places, for every
 * mail and for each kind of mail. What may stand in it, whose value wins between a brand
 * and its company, and what an off switch or a `null` there leaves the brand with.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { validateConfig, setAtPath } = require('../../src/index.js');
const { loadUnderCompany } = require('../lib/_under-company.js');

// Every name a value may hold in braces
const NAMES = ['mail.name', 'mail.type', 'brand.id', 'brand.name', 'date.month', 'date.year', 'season.name', 'holiday.name'];

const PLACES = ['marketing.utm', 'marketing.transactional.utm', 'marketing.campaigns.utm', 'marketing.newsletter.utm'];

const DEFAULTS = { enabled: true, utm_source: '{brand.id}', utm_medium: 'email', utm_campaign: '{mail.name}', utm_content: '{mail.type}' };

/** What the config check says of <value> at a dotted path, on an otherwise valid brand. */
function errorsAt(path, value) {
  const config = { brand: { id: 'acme', name: 'Acme' } };
  setAtPath(config, path, value);

  return validateConfig(config).errors;
}

/** The check has one finding, and it starts with these words. */
function assertOneFinding(errors, start) {
  assert.strictEqual(errors.length, 1, `one finding, got ${JSON.stringify(errors)}`);
  assert.ok(errors[0].startsWith(start), `${errors[0]} starts with: ${start}`);
}

describe('What may stand in a utm section', () => {
  test('a section for every mail beside one for a kind of mail and another turned off is a valid config', () => {
    assert.deepStrictEqual(errorsAt('marketing', {
      utm: { utm_source: 'acme_mail' },
      newsletter: { utm: { utm_campaign: 'digest_{date.month}' } },
      transactional: { utm: false },
    }), []);
  });

  test('at each of the four places a text, a name in braces, both, a null and an on/off switch pass, and so do `false` and `null` for the section', () => {
    for (const place of PLACES) {
      for (const section of [
        { enabled: false },
        { enabled: true, utm_source: 'Acme Mail', utm_medium: 'email', utm_campaign: 'mail_{mail.name}', utm_term: NAMES.map((name) => `{${name}}`).join('_'), utm_content: null },
        false,
        null,
      ]) {
        assert.deepStrictEqual(errorsAt(place, section), [], `${place}: ${JSON.stringify(section)}`);
      }
    }
  });

  test('any other bare value at one of the four places is one finding that names it, and so is `false` for the account mails', () => {
    for (const place of PLACES) {
      for (const [value, got] of [[true, 'boolean'], ['acme_mail', 'string'], [24, 'number']]) {
        assert.deepStrictEqual(errorsAt(place, value), [`config.${place} has wrong type: got ${got}, expected object`]);
      }
    }

    assert.deepStrictEqual(errorsAt('marketing.transactional', false), ['config.marketing.transactional has wrong type: got boolean, expected object']);
  });

  test('a key omega does not know, a value that is no text, a name in braces omega does not know and a brace left open are one finding each', () => {
    for (const place of PLACES) {
      assertOneFinding(errorsAt(place, { utm_id: 'acme' }), `config.${place}.utm_id is not a key the schema declares.`);
      assert.deepStrictEqual(errorsAt(place, { utm_source: 24 }), [`config.${place}.utm_source has wrong type: got number, expected string`]);
      assert.deepStrictEqual(errorsAt(place, { enabled: 'no' }), [`config.${place}.enabled has wrong type: got string, expected boolean`]);

      for (const [key, value] of [['utm_source', '{user.email}'], ['utm_campaign', 'digest_{date.month'], ['utm_term', '{brand.url}'], ['utm_content', '{mail.type}_{discount.code}']]) {
        const errors = errorsAt(place, { [key]: value });

        assertOneFinding(errors, `config.${place}.${key} "${value}" does not match expected pattern`);
        assert.deepStrictEqual(NAMES.filter((name) => !errors[0].includes(name)), [], `it lists every name: ${errors[0]}`);
      }
    }
  });
});

describe('Whose utm section a brand has', () => {
  /** The marketing section a brand of a company loads, each of the two saying what is given here. */
  const marketingOf = ({ brand, company } = {}) => loadUnderCompany({ brand: { marketing: brand }, company: { marketing: company } }).marketing;

  test('omega\'s defaults, at the place for every mail alone, while nobody writes a line', () => {
    const marketing = marketingOf();

    assert.deepStrictEqual(marketing.utm, DEFAULTS);
    assert.deepStrictEqual(['transactional', 'campaigns', 'newsletter'].filter((kind) => marketing[kind]?.utm !== undefined), [], 'no kind of mail says anything of its own');
  });

  test('the brand\'s own value, else its company\'s, each value on its own', () => {
    const { utm } = marketingOf({ company: { utm: { utm_source: 'group', utm_medium: 'mail' } }, brand: { utm: { utm_source: 'acme_mail' } } });

    assert.deepStrictEqual(utm, { ...DEFAULTS, utm_source: 'acme_mail', utm_medium: 'mail' });
  });

  test('omega\'s defaults again, when the brand turns on what its company turned off', () => {
    assert.strictEqual(marketingOf({ company: { utm: false } }).utm, false, 'the company\'s answer reaches the brand');
    assert.deepStrictEqual(marketingOf({ company: { utm: false }, brand: { utm: { enabled: true } } }).utm, DEFAULTS);
  });

  test('none for one kind of mail, when the brand takes back with a null what its company wrote there', () => {
    const marketing = marketingOf({ company: { newsletter: { utm: false } }, brand: { newsletter: { utm: null } } });

    assert.strictEqual(marketing.newsletter.utm ?? null, null);
    assert.deepStrictEqual(marketing.utm, DEFAULTS, 'what every mail has stands');
  });
});
