/**
 * The footer copyright line: a sub-brand credits the parent company from the
 * RESOLVED `company` section (#677: the loader fills name/url from the parent's
 * own config, the brand types only `company: { id }`), never a typed literal.
 * The loader's `company.credit` decides: false gives the plain line, true
 * credits the parent as plain text with no url and as a link with one. The
 * year keeps coming from site.omega.date.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { buildWith, miniData } = require('./lib/build.js');
const { THEMES_DIR } = require('./lib/web-target.js');

function copyrightLine(html) {
  const match = html.match(/class="?omega-footer__copyright"?[^>]*>([\s\S]*?)<\/span>/);
  assert.ok(match, 'the footer renders a copyright span');
  return match[1].replace(/\s+/g, ' ').trim();
}

describe('footer-copyright', () => {
  test('company.credit false → the plain brand line stands, whatever company.name holds', async () => {
    const company = { id: 'mini-holdings', name: 'Mini Holdings', url: 'https://miniholdings.example.com', images: {}, credit: false };
    const pages = await buildWith({ ...miniData, company }, {}, 'footer-copyright-none');
    const line = copyrightLine(pages.get('/'));

    assert.ok(line.includes('MiniCo. All rights reserved.'), `plain line: ${line}`);
    assert.ok(!line.includes(' by ') && !line.includes('Mini Holdings'), 'another name, not credited');
  });

  test('company.credit true with no url → the parent is credited as plain text', async () => {
    const pages = await buildWith(
      { ...miniData, company: { id: 'mini-holdings', name: 'Mini Holdings', url: null, images: {}, credit: true } },
      {},
      'footer-copyright-text',
    );
    const line = copyrightLine(pages.get('/'));

    assert.ok(line.includes('MiniCo by Mini Holdings. All rights reserved.'), `credited: ${line}`);
    assert.ok(!line.includes('<a') && !line.includes('href'), 'no url configured, so no link and no empty href');
  });

  test('company.credit true with a url → the parent name links the parent site', async () => {
    const pages = await buildWith(
      {
        ...miniData,
        company: { id: 'mini-holdings', name: 'Mini Holdings', url: 'https://miniholdings.example.com', images: {}, credit: true },
      },
      {},
      'footer-copyright-link',
    );
    const line = copyrightLine(pages.get('/'));

    assert.ok(line.includes('MiniCo by <a href="https://miniholdings.example.com">Mini Holdings</a>. All rights reserved.'), `linked: ${line}`);
  });

  test('the base row carries the framework powered-by line', async () => {
    const pages = await buildWith(miniData, {}, 'footer-powered');
    const html = pages.get('/');
    const match = html.match(/class="omega-footer__powered"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/);

    assert.ok(match, 'the footer renders a powered-by span');
    const line = match[1].replace(/\s+/g, ' ').trim();

    assert.ok(line.includes('Powered by'), `powered line: ${line}`);
    assert.ok(line.includes('<a href="https://omegajs.dev" target="_blank" rel="noopener">omegajs.dev</a>'), `linked framework site: ${line}`);
    assert.ok(/data-omega-fa="solid\/bolt"><svg/.test(line), `bolt icon inlined: ${line}`);
  });

  test('#320: a LICENSED build drops the attribution, and nothing else moves', async () => {
    const pages = await buildWith(
      miniData,
      { license: { status: 'licensed', payments: 'live', attribution: 'removed' } },
      'footer-powered-licensed',
    );
    const html = pages.get('/');

    assert.ok(!/omega-footer__powered/.test(html), 'a licensed deploy ships no framework attribution');
    assert.ok(!/omegajs\.dev/.test(html), 'no stray link either');
    assert.ok(copyrightLine(html).includes('MiniCo. All rights reserved.'), "the brand's own copyright is untouched");
  });

  test('#379: the bolt and attribution links take the brand primary in both themes', () => {
    const themes = THEMES_DIR;
    const classy = fs.readFileSync(path.join(themes, 'classy', 'css', 'layout', '_footer.scss'), 'utf8');
    const newsflash = fs.readFileSync(path.join(themes, 'newsflash', 'css', 'layout', '_general.scss'), 'utf8');

    const block = (sheet, selector) => {
      const match = sheet.match(new RegExp(`\\.${selector}\\s*\\{([\\s\\S]*?)\\n  \\}`));
      assert.ok(match, `${selector} rule exists`);
      return match[1];
    };

    // Classy: accent bolt + accent links (copyright parent link included)
    const classyPowered = block(classy, 'omega-footer__powered');
    assert.ok(/\.fa\s*\{[^}]*var\(--omega-accent\)/.test(classyPowered), 'classy bolt is accent');
    assert.ok(/a\s*\{[^}]*var\(--omega-accent\)/.test(classyPowered), 'classy powered link is accent');
    const classyCopyright = block(classy, 'omega-footer__copyright');
    assert.ok(/a\s*\{[^}]*var\(--omega-accent\)/.test(classyCopyright), 'classy parent-company link is accent');

    // Newsflash: its primary is volt
    const nfPowered = block(newsflash, 'omega-footer__powered');
    assert.ok(/\.fa\s*\{[^}]*var\(--nf-volt\)/.test(nfPowered), 'newsflash bolt is volt');
    assert.ok(/a\s*\{[^}]*var\(--nf-volt\)/.test(nfPowered), 'newsflash powered link is volt');
    const nfCopyright = block(newsflash, 'omega-footer__copyright');
    assert.ok(/a\s*\{[^}]*var\(--nf-volt\)/.test(nfCopyright), 'newsflash parent-company link is volt');
  });
});
