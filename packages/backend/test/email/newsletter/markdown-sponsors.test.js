/**
 * The newsletter's markdown copy (newsletter.md) shows the same sponsors as the
 * HTML email, in the same places, each with every field the brand wrote for it.
 * Renders hand-built issues in process: no AI, no network, no Firebase.
 */
const { renderMarkdown } = require('../../../dist/omega/libraries/email/generators/lib/markdown-renderer.js');
const { renderNewsletter } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const BRAND = { id: 'testco', name: 'TestCo', url: 'https://testco.example' };

const SECTIONS = [
  { title: 'Alpha story', body: 'Alpha body text.', image_prompt: '' },
  { title: 'Beta story', body: 'Beta body text.', image_prompt: '' },
  { title: 'Gamma story', body: 'Gamma body text.', image_prompt: '' },
];

const FULL_SPONSOR = {
  label: 'Acme',
  headline: 'Acme ships faster',
  body: 'Acme builds the tools busy teams trust.',
  image: 'https://acme.example/banner.png',
  url: 'https://acme.example/offer',
  ctaLabel: 'Try Acme',
  position: 'top',
};

// A fresh issue per call, tagged with its template as the generator tags it
function issue(sections = SECTIONS) {
  const structure = {
    subject: 'The weekly issue',
    preheader: 'What moved this week.',
    intro: 'Here is what moved this week.',
    sections: sections.map((section) => ({ ...section })),
    signoff: 'Best,\nThe TestCo Team',
    citations: [],
  };

  Object.defineProperty(structure, '_meta', { enumerable: false, value: { template: 'clean' } });

  return structure;
}

function markdown(sponsorships, sections) {
  return renderMarkdown({ structure: issue(sections), brand: BRAND, imagePaths: [], sponsorships });
}

describe('Newsletter markdown sponsors', () => {
  test('a full sponsor shows its headline, body, image, link and button label', () => {
    const md = markdown([FULL_SPONSOR]);
    const image = '![Acme ships faster](https://acme.example/banner.png)';

    assert.ok(md.includes(`[${image}](https://acme.example/offer)`), `the image, alt text the headline, linking to the url, in:\n${md}`);
    assert.ok(md.replace(image, '').includes('Acme ships faster'), `the headline as text, in:\n${md}`);
    assert.ok(md.includes('Acme builds the tools busy teams trust.'), `the body, in:\n${md}`);
    assert.ok(md.includes('[Try Acme](https://acme.example/offer)'), `the button label linking to the url, in:\n${md}`);
  });

  test('a sponsor with no position stands between the same two sections as in the HTML', async () => {
    const sponsor = { headline: 'Midway pitch', body: 'Midway body.', url: 'https://midway.example/' };
    const md = markdown([sponsor]);

    assert.ok(md.indexOf('Alpha story') < md.indexOf('Midway pitch'), `after the first section, in:\n${md}`);
    assert.ok(md.indexOf('Midway pitch') < md.indexOf('Beta story'), `before the second section, in:\n${md}`);

    const { html } = await renderNewsletter({
      brand: BRAND,
      newsletterConfig: { template: 'clean' },
      structure: issue(),
      imagePaths: [],
      campaign: 'fixture',
      sponsorships: [sponsor],
    });

    assert.ok(html.indexOf('Alpha story') < html.indexOf('Midway pitch'), 'the HTML has it after the first section');
    assert.ok(html.indexOf('Midway pitch') < html.indexOf('Beta story'), 'the HTML has it before the second section');
  });

  test('two sponsors at the top both show, in their order', () => {
    const md = markdown([
      { headline: 'First pitch', url: 'https://first.example/', position: 'top' },
      { headline: 'Second pitch', url: 'https://second.example/', position: 'top' },
    ]);

    assert.ok(md.includes('First pitch'), `the first sponsor, in:\n${md}`);
    assert.ok(md.indexOf('First pitch') < md.indexOf('Second pitch'), `the second sponsor after the first, in:\n${md}`);
    assert.ok(md.indexOf('Second pitch') < md.indexOf('Alpha story'), `both before the first section, in:\n${md}`);
  });

  test('a sponsor with no url is left out, with no bare "Sponsored"', () => {
    const md = markdown([{ headline: 'Orphan pitch', body: 'Orphan body.', position: 'top' }]);

    assert.ok(!md.includes('Orphan pitch'), `no sponsor headline, in:\n${md}`);
    assert.ok(!/sponsored/i.test(md), `no "Sponsored", in:\n${md}`);
  });

  test('a middle sponsor shows in an issue with one section, and with none', () => {
    const sponsor = { headline: 'Lonely pitch', url: 'https://lonely.example/', position: 'middle' };
    const one = markdown([sponsor], [SECTIONS[0]]);
    const none = markdown([sponsor], []);

    assert.ok(one.includes('Lonely pitch'), `one section, in:\n${one}`);
    assert.ok(none.includes('Lonely pitch'), `no section, in:\n${none}`);
  });

  test('a sponsor\'s eyebrowText stands in place of "Sponsored"', () => {
    const md = markdown([{ ...FULL_SPONSOR, eyebrowText: 'Presented by Acme' }]);

    assert.ok(md.includes('Presented by Acme'), `the eyebrow, in:\n${md}`);
    assert.ok(!/sponsored/i.test(md), `no "Sponsored", in:\n${md}`);
  });

  test('no sponsors leaves the markdown as it was', () => {
    const expected = [
      '# The weekly issue',
      '_What moved this week._',
      'Here is what moved this week.',
      '---',
      '## Alpha story\n\nAlpha body text.',
      '---',
      '## Beta story\n\nBeta body text.',
      '---',
      '## Gamma story\n\nGamma body text.',
      '---',
      'Best,  \nThe TestCo Team',
      '---\n_You\'re receiving this because you subscribed to [TestCo](https://testco.example)._',
    ].join('\n\n');

    assert.equal(markdown([]), `${expected}\n`);
    assert.equal(markdown(undefined), `${expected}\n`);
  });
});
