/**
 * The newsletter's colors: its pictures, links and buttons take the brand's own color, unless
 * the brand writes another in `marketing.newsletter.content.theme`. The real makers and
 * renderer run in process, with the paid AI alone stood in for.
 */
const cheerio = require('cheerio');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const aiPictures = require('../../../dist/omega/libraries/email/generators/lib/image-illustrator.js');
const drawnPictures = require('../../../dist/omega/libraries/email/generators/lib/svg-illustrator.js');
const { renderNewsletter, renderEmail } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
const { contrast, parseHex } = require('../../../dist/vendor/devkit/brand-tokens.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { modelServer } = require('../../lib/_model-server.js');

const BRAND = {
  id: 'testco',
  name: 'TestCo',
  url: 'https://testco.example',
  contact: { email: 'hello@testco.example' },
  images: {},
};

// One issue per template, in its own content shape. None of them has a button
const ISSUES = {
  clean: require('../../fixtures/email/clean.json'),
  editorial: require('../../fixtures/email/editorial.json'),
  'field-report': require('../../fixtures/email/field-report.json'),
};

const [LEAD, ...REST] = ISSUES.clean.sections;

// The clean issue with a button under its lead section
const WITH_BUTTON = { sections: [{ ...LEAD, cta: { label: 'Read on', url: 'https://testco.example/blog/lead' } }, ...REST] };

// omega's own three colors: the primary one, the text and the page
const OMEGA = { primary: '#5b5bff', text: '#1e1e2a', page: '#f6f7fb' };

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400"/></svg>';

/** What a picture maker takes for a brand of this color and this written theme. */
const pictureOf = ({ color, theme }) => ({ imagePrompt: 'A box.', brand: { ...BRAND, color }, newsletterConfig: { template: 'clean', theme } });

/** The prompt an AI picture is asked for, its one call to the AI answered here: a real picture costs money. */
async function aiPrompt(look) {
  const { ctx } = ownContext(ownOmega());
  const asked = [];

  ctx.ai.image = async ({ prompt }) => {
    asked.push(prompt);

    return { buffer: await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer() };
  };
  await aiPictures.generateSectionImage({ ...pictureOf(look), ai: ctx.ai, ctx });

  return asked[0];
}

/** A drawn picture, and the prompt it is asked for, the model answering `replies`. */
async function drawPicture(t, look, replies = [SVG]) {
  const requests = modelServer(t, replies);
  const { ctx } = ownContext(ownOmega());
  const { newsletterConfig, ...section } = pictureOf(look);
  const picture = await drawnPictures.generateSectionImage({ ...section, newsletterConfig: { ...newsletterConfig, method: { image: 'svg' } }, ai: ctx.ai, ctx });

  return { picture, prompt: JSON.stringify(requests[0].body) };
}

/** A picture's prompt names the first color as its primary one, and the others too. */
function assertNames(prompt, primary, ...others) {
  assert.match(prompt, new RegExp(`primary[^#]*${primary}`, 'i'));
  for (const color of others) assert.ok(prompt.toLowerCase().includes(color), `${color} is in the prompt:\n${prompt}`);
}

/** Whether green leads in any pixel: it does in a green brand's color, faded or not, and in none of omega's own three. */
async function showsGreen(png) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });

  for (let at = 0; at < data.length; at += info.channels) {
    if (data[at + 1] > data[at] && data[at + 1] > data[at + 2]) return true;
  }

  return false;
}

/** The HTML of a template's issue for a brand of this color and this written theme, in lower case. */
async function mail(template, { color, theme } = {}, changes = {}) {
  const { html } = await renderNewsletter({
    brand: { ...BRAND, color },
    newsletterConfig: { template, theme },
    structure: { ...structuredClone(ISSUES[template]), ...changes },
    imagePaths: [],
    campaign: 'fixture',
  });

  return html.toLowerCase();
}

/** The color some words of a mail are shown in: their own element's, else that of the nearest one around it. */
function inkOf(html, words) {
  const $ = cheerio.load(html);
  const element = $('*').filter((index, node) => $(node).text().trim() === words.toLowerCase()).last();

  return element.add(element.parents()).filter((index, node) => $(node).css('color')).last().css('color');
}

/** The three colors of a clean issue, read where each is seen: a source's number, the intro and the page. */
async function cleanColors(look) {
  const html = await mail('clean', look);

  return { primary: inkOf(html, '[1]'), text: inkOf(html, ISSUES.clean.intro), page: cheerio.load(html)('body').css('background-color') };
}

/** The buttons of a clean issue that are filled with this color: each one's label, and the color of its words. */
async function buttonsIn(fill, look) {
  const $ = cheerio.load(await mail('clean', look, WITH_BUTTON));
  const filled = $('a').toArray().filter((node) => $(node).css('background') === fill);

  return Object.fromEntries(filled.map((node) => [$(node).text().trim(), $(node).css('color')]));
}

/** In each template the labels are in this color, and so is all else that omega's own newsletter has in its purple. */
async function assertDrawnIn(color, look) {
  for (const template of Object.keys(ISSUES)) {
    const html = await mail(template, look);

    assert.strictEqual(inkOf(html, '[1]'), color, `${template}: a source's number`);
    assert.strictEqual(html, (await mail(template)).replaceAll(OMEGA.primary, color), `${template}: its links, labels and lines`);
  }
}

describe('A newsletter of a brand that states its color', () => {
  const green = { color: '#166534' };
  const yellow = { color: '#FFD600' };

  test('an AI picture is asked for in the brand\'s color', async () => {
    assertNames(await aiPrompt(green), '#166534');
  });

  test('a drawn picture is asked for in the brand\'s color, and so is the one that stands in when it fails', async (t) => {
    const { prompt, picture } = await drawPicture(t, green, ['a box, in words', 'a box, in words again']);

    assertNames(prompt, '#166534');
    assert.strictEqual(picture.fallback, true, 'no reply held a picture');
    assert.ok(await showsGreen(picture.png), 'the picture that stands in is in the brand\'s green');
  });

  test('the links and labels of each template are in the brand\'s color, and the button is filled with it', async () => {
    await assertDrawnIn('#166534', green);
    assert.deepStrictEqual(await buttonsIn('#166534', green), { 'read on': '#ffffff' });
  });

  test('a pale color fills the pictures and the button, under dark words, and the links are a shade of it that can be read', async (t) => {
    assertNames(await aiPrompt(yellow), '#FFD600');
    assertNames((await drawPicture(t, yellow)).prompt, '#FFD600');
    assert.deepStrictEqual(await buttonsIn('#ffd600', yellow), { 'read on': '#111213' });

    const { primary: link, page } = await cleanColors(yellow);

    for (const ground of ['#ffffff', page]) {
      const ratio = contrast(parseHex(link), parseHex(ground));

      assert.ok(ratio >= 3, `${link} on ${ground} is ${ratio.toFixed(2)} to 1`);
    }
    await assertDrawnIn(link, yellow);
  });
});

describe('A newsletter whose theme is written', () => {
  test('a written primary color wins over the brand\'s, in pictures, links and button', async (t) => {
    const look = { color: '#166534', theme: { primaryColor: '#000000' } };

    assertNames(await aiPrompt(look), '#000000');
    assertNames((await drawPicture(t, look)).prompt, '#000000');
    await assertDrawnIn('#000000', look);
    assert.deepStrictEqual(await buttonsIn('#000000', look), { 'read on': '#ffffff' });
  });

  test('a written pale color is used as it is, for links too, and the words on its button are dark', async () => {
    const look = { theme: { primaryColor: '#FFD600' } };

    await assertDrawnIn('#ffd600', look);
    assert.deepStrictEqual(await buttonsIn('#ffd600', look), { 'read on': '#111213' });
  });

  test('a written text and page color win, and the rest is the brand\'s color', async (t) => {
    const look = { color: '#166534', theme: { secondaryColor: '#3b0764', accentColor: '#fef3c7' } };

    assertNames(await aiPrompt(look), '#166534', '#3b0764', '#fef3c7');
    assertNames((await drawPicture(t, look)).prompt, '#166534', '#3b0764', '#fef3c7');
    assert.deepStrictEqual(await cleanColors(look), { primary: '#166534', text: '#3b0764', page: '#fef3c7' });
    assert.deepStrictEqual(await buttonsIn('#166534', look), { 'read on': '#ffffff' });
  });
});

describe('A newsletter with no color of its own', () => {
  test('its pictures and its text are in the same three colors, omega\'s', async (t) => {
    const { primary, text, page } = OMEGA;

    assertNames(await aiPrompt({}), primary, text, page);
    assertNames((await drawPicture(t, {})).prompt, primary, text, page);
    assert.deepStrictEqual(await cleanColors({}), OMEGA);
    assert.deepStrictEqual(await buttonsIn(primary, {}), { 'read on': '#ffffff' });
  });

  test('a brand color that cannot be read gives omega\'s too', async () => {
    assert.deepStrictEqual(await cleanColors({ color: 'grass green' }), OMEGA);
    assert.deepStrictEqual(await buttonsIn(OMEGA.primary, { color: 'grass green' }), { 'read on': '#ffffff' });
  });
});

describe('The mails that are no newsletter', () => {
  const MAILS = {
    card: { title: 'Your export is ready', message: '<p>It holds <strong>42</strong> rows.</p>', button: { url: 'https://testco.example/exports', text: 'Open it' } },
    order: {
      event: 'confirmation',
      id: 'ORD-12345',
      type: 'subscription',
      unified: { product: { id: 'premium', name: 'Premium' }, payment: { price: 9.99, frequency: 'monthly' } },
      _computed: { totalToday: '9.99' },
    },
  };

  for (const [template, content] of Object.entries(MAILS)) {
    test(`the brand's color changes nothing in the ${template} mail`, async () => {
      const rendered = await Promise.all([undefined, '#FFD600'].map(async (color) => {
        const brand = { ...BRAND, color };
        const { html } = await renderEmail({ brand, template, data: { brand, company: { name: 'TestCo', images: {} }, content, email: { subject: 'Hi', preview: 'Hi' }, signoff: { type: 'team' } } });

        return html;
      }));

      assert.strictEqual(rendered[1], rendered[0]);
    });
  }
});
