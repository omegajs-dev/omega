/**
 * The terms and privacy blueprints name the parent company in the document's
 * own text when the loader's `company.credit` is true, and never when it is
 * false, whatever `company.name` holds. The document foot's legal-entity line
 * is the layout's, so only the document body is read.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { buildWith, miniData } = require('../../lib/build.js');

const LEGAL_PAGES = ['/terms', '/privacy'];

// The legal document's own text: from the article to the layout's document foot.
function documentBody(html, url) {
  const match = html.match(/data-legal-doc>([\s\S]*?)<footer class="omega-legal__doc-foot/);
  assert.ok(match, `${url} renders its legal document`);
  return match[1];
}

function companyOf(credit) {
  return { id: 'mini-holdings', name: 'Mini Holdings', url: 'https://miniholdings.example.com', images: {}, credit };
}

/** The privacy document of a brand, sentence by sentence; `sentry` is its settings there, none for a brand without. */
async function privacySentences(sentry) {
  const pages = await buildWith({ ...miniData, ...(sentry && { monitoring: { providers: { sentry } } }) }, {}, 'legal-recording');
  return documentBody(pages.get('/privacy'), '/privacy').replace(/<[^>]+>/g, ' ').split(/(?<=\.)\s+/);
}

describe('legal-parent', () => {
  test('the privacy page of a brand that has visits recorded tells of it, and no other brand\'s says a word more', async () => {
    const dsn = 'https://key@o1.ingest.sentry.io/1';
    const without = await privacySentences();
    const more = async (sentry) => (await privacySentences(sentry)).filter((sentence) => !without.includes(sentence)).join(' ');

    assert.match(await more({ dsn }), /\brecord/i);
    assert.match(await more({ dsn, replaysSessionSampleRate: 0 }), /\brecord/i, 'the visits an error ends are still recorded');
    assert.strictEqual(await more({ dsn, replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 0 }), '');
  });

  test('company.credit true → the terms and privacy documents name the parent', async () => {
    const pages = await buildWith({ ...miniData, company: companyOf(true) }, {}, 'legal-parent-credit');

    for (const url of LEGAL_PAGES) {
      assert.ok(documentBody(pages.get(url), url).includes('Mini Holdings'), `${url} names the parent`);
    }
  });

  test('company.credit false → neither document names the company, whatever company.name holds', async () => {
    const pages = await buildWith({ ...miniData, company: companyOf(false) }, {}, 'legal-parent-none');

    for (const url of LEGAL_PAGES) {
      assert.strictEqual(documentBody(pages.get(url), url).includes('Mini Holdings'), false, `${url} names no parent`);
    }
  });
});
