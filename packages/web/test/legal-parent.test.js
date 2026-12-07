/**
 * The terms and privacy blueprints name the parent company in the document's
 * own text when the loader's `company.credit` is true, and never when it is
 * false, whatever `company.name` holds. The document foot's legal-entity line
 * is the layout's, so only the document body is read.
 */
const defineCases = require('@omega.js/devkit/test/define-cases');
const expect = require('@omega.js/devkit/test/expect');
const { buildWith, miniData } = require('./lib/build.js');

const LEGAL_PAGES = ['/terms', '/privacy'];

// The legal document's own text: from the article to the layout's document foot.
function documentBody(html, url) {
  const match = html.match(/data-legal-doc>([\s\S]*?)<footer class="omega-legal__doc-foot/);
  expect(match, `${url} renders its legal document`).toBeTruthy();
  return match[1];
}

function companyOf(credit) {
  return { id: 'mini-holdings', name: 'Mini Holdings', url: 'https://miniholdings.example.com', images: {}, credit };
}

module.exports = defineCases({
  type: 'group',
  description: 'legal-parent',
  tests: [
    {
      name: 'company.credit true → the terms and privacy documents name the parent',
      run: async (ctx) => {
        const pages = await buildWith({ ...miniData, company: companyOf(true) }, {}, 'legal-parent-credit');

        for (const url of LEGAL_PAGES) {
          ctx.expect(documentBody(pages.get(url), url).includes('Mini Holdings'), `${url} names the parent`).toBeTruthy();
        }
      },
    },

    {
      name: 'company.credit false → neither document names the company, whatever company.name holds',
      run: async (ctx) => {
        const pages = await buildWith({ ...miniData, company: companyOf(false) }, {}, 'legal-parent-none');

        for (const url of LEGAL_PAGES) {
          ctx.expect(documentBody(pages.get(url), url).includes('Mini Holdings'), `${url} names no parent`).toBe(false);
        }
      },
    },
  ],
});
