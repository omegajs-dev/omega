/**
 * The account page's CONNECTION CARDS: the CONFIG is the only list of providers
 * a user can link. The framework's config DEFAULTS carry each packaged
 * provider's name, logo and description, and a brand's values win through the
 * merge chain. A provider with no name and logo gets the unsupported card.
 *
 * The markup is the REAL Liquid include over the REAL base theme, read here for
 * the half the build draws, and stood in a page under the REAL section for the rest.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { schemaDefaults } = require('../../../../dist/vendor/config/index.js');
const { THEMES_DIR } = require('../../../lib/web-target.js');
const { connectionCards, ACCOUNT_LAYOUT, LOGOS_DIR } = require('../../../lib/account-markup.js');
const { connectionsPage } = require('../../../lib/account-page.js');

const MARKS_DIR = path.join(LOGOS_DIR, 'brandmarks', 'original');
const ACCOUNT_SOURCE = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');

// The framework's own card table: the LOWEST layer of the merge chain, so a
// brand that writes `google: { enabled: true }` resolves to all of this
const PACKAGED = schemaDefaults().connections;

// A logo a brand names by URL is an <img> off its own CDN
const HOUSE_LOGO = 'https://cdn.test/house.svg';
const ROUTES = { [HOUSE_LOGO]: { abort: true } };

// A brand's RESOLVED config: two packaged providers it enabled (nothing else
// declared, so the defaults are what draw them), one of its own with card
// fields and no switch written, and one with nothing to draw
const CONNECTIONS_CONFIG = {
  google: { ...PACKAGED.google, enabled: true },
  twitch: { ...PACKAGED.twitch, enabled: true },
  'house-sso': { name: 'House SSO', logo: HOUSE_LOGO },
  'no-card': { enabled: true },
};

/** Every `connection-<id>` CARD the markup carries, in order (never its form). */
function cardIds(html) {
  return [...html.matchAll(/id="connection-([A-Za-z0-9_-]+)"/g)]
    .map((match) => match[1])
    .filter((id) => !id.startsWith('form-'));
}

/** The first path data in a shipped mark: enough to tell one mark from another. */
function markSignature(name) {
  const svg = fs.readFileSync(path.join(MARKS_DIR, `${name}.svg`), 'utf8');

  return svg.match(/ d="([^"]{40,})"/)[1].slice(0, 40);
}

/**
 * What the section shows for one account: each card on screen as its id, its words
 * and the buttons a visitor can press on it, and whether the empty message is up.
 * With <isSaved> the account is the browser's own copy, before the server has answered.
 */
async function shownCards(connections, stored, { isSaved = false } = {}) {
  const { call } = await connectionsPage(connections, { stored: isSaved ? {} : stored, routes: ROUTES });

  if (isSaved) {
    await call(async ({ account, connections: section }, document, config) => {
      await section.loadData(account.userOf(document), null, config, true, false);
    }, stored, connections);
  }

  return call(() => {
    const shown = ($el) => !$el.closest('.d-none');

    return {
      cards: [...document.querySelectorAll('#connections-list > [id^="connection-"]')].filter(shown).map(($card) => ({
        id: $card.id,
        text: $card.textContent.replace(/\s+/g, ' ').trim(),
        controls: [...$card.querySelectorAll('button')].filter(shown).map(($button) => $button.textContent.trim()),
      })),
      empty: shown(document.getElementById('connections-empty')),
    };
  });
}

/** One linked account, as tokenize stores it under its identity id. */
function linkedAccount(id, name) {
  return {
    type: 'oauth2',
    token: { access_token: `access-${id}`, refresh_token: `refresh-${id}` },
    identity: { id, name },
  };
}

function accountWith(...accounts) {
  return { connections: { google: Object.fromEntries(accounts.map((entry) => [entry.identity.id, entry])) } };
}

/** Every `.html` under the theme tree, so a case can read what ships. */
function themeFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return themeFiles(full);
    }

    return entry.name.endsWith('.html') ? [full] : [];
  });
}

describe('connections-cards', () => {
  test('the framework ships a card for every packaged provider, in the config defaults', () => {
    const expected = ['google', 'discord', 'spotify', 'twitch', 'kick'];

    assert.deepStrictEqual(Object.keys(PACKAGED).sort(), [...expected].sort(), 'the five providers @omega.js/backend ships a module for');

    for (const provider of expected) {
      const entry = PACKAGED[provider];

      assert.ok(entry.name, `${provider} has the name its card says`);
      assert.ok(entry.description, `${provider} has the line under it`);
      assert.ok(!entry.logo.includes('/') && !entry.logo.includes(':'), `${provider}'s logo is a mark NAME, never a CDN url: ${entry.logo}`);
      assert.ok(fs.existsSync(path.join(MARKS_DIR, `${entry.logo}.svg`)), `and the mark SHIPS in this package: ${entry.logo}.svg`);
    }
  });

  test('a brand that only ENABLES a packaged provider gets a drawn card', async () => {
    const html = await connectionCards({ google: { ...PACKAGED.google, enabled: true } });

    assert.deepStrictEqual(cardIds(html), ['google'], 'the config is the whole list');
    assert.ok(html.includes('>Google<'), "the name comes from the framework's defaults");
    assert.ok(html.includes('<svg'), 'and the logo is the packaged mark, inlined by omega_logo');
    assert.ok(!html.includes('<img'), 'never an <img> for a mark name');
    assert.ok(!html.includes('cdn.itwcreativeworks.com'), 'and nothing points at the CDN files that 404');
    assert.ok(html.includes(markSignature('google')), "the mark drawn is the one the logo names");
  });

  test("a brand's own logo wins over the packaged one, and a URL still renders an img", async () => {
    const overridden = await connectionCards({ google: { ...PACKAGED.google, enabled: true, logo: 'github' } });

    assert.ok(overridden.includes(markSignature('github')), "the brand's mark is what is drawn");
    assert.ok(!overridden.includes(markSignature('google')), 'and the packaged one is not');

    const url = await connectionCards({ google: { ...PACKAGED.google, enabled: true, logo: 'https://cdn.test/google.svg' } });

    assert.ok(url.includes('<img'), 'a full URL is still an <img>');
    assert.ok(url.includes('https://cdn.test/google.svg'), 'pointing at what the brand named');
  });

  test('no connections: frontmatter row sits anywhere in the theme', () => {
    const offenders = themeFiles(THEMES_DIR).filter((file) => {
      const source = fs.readFileSync(file, 'utf8');

      if (!source.startsWith('---')) {
        return false;
      }

      const frontmatter = yaml.load(source.split('---')[1]) || {};

      return Object.prototype.hasOwnProperty.call(frontmatter, 'connections');
    });

    assert.deepStrictEqual(offenders, [], `the config is the only card list: ${offenders.join(', ')}`);
    assert.ok(ACCOUNT_SOURCE.includes('{% include frontend/sections/account-connections.html %}'), 'the layout renders the shared connections include');
  });

  test('an enabled provider with a card is shown; one without gets the unsupported card', async () => {
    const { cards, empty } = await shownCards(CONNECTIONS_CONFIG);

    assert.deepStrictEqual(cards.map(({ id }) => id), ['connection-google', 'connection-twitch', 'connection-house-sso', 'connection-no-card-unconfigured'], 'a packaged provider the brand enabled, a brand\'s own with no allowlist to be on, and the one provider that had no card to show');
    assert.strictEqual(empty, false, 'with cards up, nothing says there are none');

    // The description a card shows comes from the config entry, which is where
    // the framework's own default for a packaged provider lives
    assert.ok(cards[0].text.includes(PACKAGED.google.description), `the packaged description is what the card says when the brand wrote none: ${cards[0].text}`);

    const warning = cards.at(-1).text;

    assert.ok(warning.includes('Unsupported connection'), 'the unsupported card says the connection is unsupported');
    assert.ok(warning.includes('"name"') && warning.includes('"logo"'), `it says what the config entry is missing: ${warning}`);
    assert.ok(!/Ultimate Jekyll Manager/i.test(warning), 'and never tells anyone to update a framework that does not exist');
  });

  test('a disabled provider is hidden, and a page with nothing enabled says so', async () => {
    const { cards, empty } = await shownCards({
      google: { ...PACKAGED.google, enabled: false },
      twitch: false,
    });

    assert.deepStrictEqual(cards, [], 'a disabled provider stays hidden even when its card exists, and never draws a warning, however the brand wrote it off');
    assert.strictEqual(empty, true, 'the empty message is shown instead');
  });

  test('a provider listed with no entry at all draws no card, not even a warning', async () => {
    const { cards } = await shownCards({ twitch: null });

    assert.deepStrictEqual(cards, []);
  });

  test('a config key that is not a legal provider name never shows a live card', async () => {
    // A provider name is `[a-z0-9-]`: the backend's confined loader refuses
    // anything else, so a key like this can never resolve to a provider at all.
    // The card may EXIST (the key carries name + logo), but it is never shown.
    const { cards } = await shownCards({ HouseSSO: { enabled: true, name: 'House SSO', logo: HOUSE_LOGO } });

    assert.deepStrictEqual(cards.map(({ id }) => id), ['connection-HouseSSO-unconfigured'], 'the card stays hidden, and the warning card is drawn instead');
    assert.match(cards[0].text, /lowercase/i, 'the warning says what a provider id may be');
    assert.match(cards[0].text, /dash/i, 'naming the allowed characters');
    assert.ok(!/"name"/.test(cards[0].text), 'and never blames the fields, which this entry has');
  });

  test('two linked accounts at max 2 draw two cards, each with its own Disconnect, and no Connect', async () => {
    const { cards } = await shownCards(
      { google: { ...PACKAGED.google, enabled: true, max: 2 } },
      accountWith(linkedAccount('sub-alpha', 'Alpha Channel'), linkedAccount('sub-beta', 'Beta Channel')),
    );

    assert.strictEqual(cards.length, 2, 'one card per account, and at max the provider\'s own Connect card is gone');
    assert.ok(cards[0].text.includes('Alpha Channel') && cards[1].text.includes('Beta Channel'), 'each named by its own account');

    for (const card of cards) {
      assert.ok(card.text.includes('Google'), `each card names the provider: ${card.text}`);
      assert.deepStrictEqual(card.controls, ['Disconnect'], 'and carries exactly one control, its own Disconnect');
    }
  });

  test('under max, the Connect control shows beside the linked account', async () => {
    const { cards } = await shownCards(
      { google: { ...PACKAGED.google, enabled: true, max: 2 } },
      accountWith(linkedAccount('sub-alpha', 'Alpha Channel')),
    );

    assert.deepStrictEqual(cards.map(({ controls }) => controls), [['Connect'], ['Disconnect']], 'one account of two allowed: the Connect control shows above the account');
    assert.ok(cards[1].text.includes('Alpha Channel'), 'the linked account has the card with the Disconnect');
  });

  test('an account in the browser\'s own copy, whose token is left out there, has its card and counts to the limit', async () => {
    const { cards } = await shownCards(
      { google: { ...PACKAGED.google, enabled: true, max: 1 } },
      accountWith({ ...linkedAccount('sub-alpha', 'Alpha Channel'), token: null }),
      { isSaved: true },
    );

    assert.deepStrictEqual(cards.map(({ controls }) => controls), [['Disconnect']], 'its card alone, and at the limit no Connect');
    assert.ok(cards[0].text.includes('Alpha Channel'));
  });

  test('a record still in the old one-level shape draws no card and keeps Connect', async () => {
    // Until the users migration runs, the record sits at `connections.google`
    // itself: its keys are not accounts, so nothing is drawn for them
    const { cards } = await shownCards(
      { google: { ...PACKAGED.google, enabled: true } },
      { connections: { google: linkedAccount('sub-alpha', 'Alpha Channel') } },
    );

    assert.deepStrictEqual(cards.map(({ controls }) => controls), [['Connect']], 'no account card is drawn, and the Connect control shows');
  });
});
