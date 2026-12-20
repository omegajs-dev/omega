/**
 * FormManager module tests: the ONE shared implementation, imported by
 * web/desktop/extension as `@omega.js/client/modules/form-manager.js`. Its
 * behavior runs over a real form; the source-shape pins keep it shared.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describe, test, clientPage, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');

const SRC_PATH = path.join(SRC, 'modules', 'form-manager.js');
const DIST_PATH = path.join(SRC, '..', 'dist', 'modules', 'form-manager.js');
const SOURCE = fs.readFileSync(SRC_PATH, 'utf8');

/**
 * A page with a form of its own and a FormManager on it, armed by the case alone.
 * `act(method, name?)` calls one and answers the form's state and whether its submit control is held.
 */
async function formPage() {
  const { call } = await clientPage({ html: '<form id="form"><button type="submit">Send</button></form>', modules: { forms: SRC_PATH } });
  await call(({ omega, forms }) => { window.form = new forms.FormManager(omega, '#form', { autoReady: false }); });
  return (method, ...args) => call((loaded, name, given) => {
    window.form[name](...given);
    return { state: window.form.state, held: document.querySelector('button').disabled };
  }, method, args);
}

describe('form-manager', () => {
  test('FormManager Module > ships in dist for consumers (exports map ./modules/*), exporting the FormManager class', async () => {
    const { FormManager } = await import(pathToFileURL(DIST_PATH));
    assert.strictEqual(typeof FormManager, 'function');
    assert.strictEqual(FormManager.name, 'FormManager');
  });

  test('FormManager Module > lives on client primitives only: relative imports, no self-name or web-alias refs', () => {
    assert.ok(SOURCE.includes("from './dom.js'"), 'dom module imported relatively');
    assert.ok(!SOURCE.includes("from '../index.js'"), 'no instance imported: the form receives omega when built');
    assert.ok(!SOURCE.includes('@omega.js/client'), 'no self-name imports (pre-publish safe)');
    assert.ok(!SOURCE.includes('__main_assets__'), 'no web-only alias refs survived the move');
  });

  test('FormManager Module > a filled honeypot field stops the submission, which reaches its handler without one', async () => {
    const { call } = await clientPage({
      html: '<form id="form"><input name="email" value="a@brand.test"><input name="honey"><button type="submit">Send</button></form>',
      modules: { forms: SRC_PATH, watch: path.join(__dirname, '..', 'lib', 'page', 'watch.js') },
    });
    const heard = await call(async ({ omega, forms, watch }) => {
      const form = new forms.FormManager(omega, '#form');
      const events = [];
      form.on('honeypot', () => events.push('honeypot'));
      form.on('submit', ({ data }) => events.push(data));
      const send = async (honey) => {
        const before = events.length;
        document.querySelector('[name="honey"]').value = honey;
        await watch.until(() => form.state === 'ready');
        document.querySelector('button').click();
        await watch.until(() => events.length > before);
      };
      await send('a bot was here');
      await send('');
      return events;
    });
    assert.deepStrictEqual(heard, ['honeypot', { email: 'a@brand.test' }], 'and the field itself is no part of the data');
  });

  // Only a page a visitor has typed in may ask before it is left, so the case types.
  for (const [named, leave] of [
    ['destroy() lets it go', () => window.form.destroy()],
    ['a form taken out of the page no longer holds it', () => document.getElementById('form').remove()],
  ]) {
    test(`FormManager teardown > a page with unsaved changes asks before it is left, and ${named}`, async (t) => {
      const { call, page, requests } = await clientPage({
        html: '<form id="form"><input name="email"><button type="submit">Send</button></form>',
        modules: { forms: SRC_PATH },
        routes: { '/next': { body: '' } },
      });
      const asked = [];
      page.on('dialog', (dialog) => {
        asked.push(dialog.type());
        dialog.dismiss();
      });
      await call(({ omega, forms }) => { window.form = new forms.FormManager(omega, '#form'); });
      await page.type('[name="email"]', 'a');

      await call(() => { location.href = '/next'; });
      await t.waitFor(() => assert.deepStrictEqual(asked, ['beforeunload']), { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(requests('/next'), [], 'the visitor stayed');

      await call(leave);
      await call(() => { location.href = '/next'; });
      await t.waitFor(() => assert.strictEqual(requests('/next').length, 1), { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(asked, ['beforeunload'], 'and nothing more was asked');
    });
  }

  test('FormManager Module > a field fills from the query string, and no ad click id fills one', async () => {
    const { call } = await clientPage({
      url: 'https://brand.test/contact?name=Ada&ttclid=abc&msclkid=def',
      html: '<form id="form"><input name="name"><input name="ttclid"><input name="msclkid"><button type="submit">Send</button></form>',
      modules: { forms: SRC_PATH },
    });
    const values = await call(({ omega, forms }) => {
      new forms.FormManager(omega, '#form', { autoReady: false });
      return ['name', 'ttclid', 'msclkid'].map((name) => document.querySelector(`[name="${name}"]`).value);
    });

    assert.deepStrictEqual(values, ['Ada', '', '']);
  });

  test('FormManager Module > constructor fails loud when the form is missing', async () => {
    const { call } = await clientPage({ modules: { forms: SRC_PATH } });
    await assert.rejects(call(({ omega, forms }) => { new forms.FormManager(omega, '#definitely-not-a-form'); }), { message: /Form not found/ });
  });

  test('FormManager gates > holds ready() until every gate resolves, with the submit control disabled meanwhile', async () => {
    const act = await formPage();
    const held = { state: 'initializing', held: true };

    await act('addGate', 'eligibility');
    await act('addGate', 'recaptcha');
    assert.deepStrictEqual(await act('ready'), held, 'a gated ready() leaves the form initializing, its submit control unpressable');
    assert.deepStrictEqual(await act('resolveGate', 'eligibility'), held, 'one answer is not both answers');
    assert.deepStrictEqual(await act('resolveGate', 'recaptcha'), { state: 'ready', held: false }, 'the last gate is what arms the form');
  });

  test('FormManager gates > resolving a gate before ready() is called still leaves the caller in charge of arming', async () => {
    const act = await formPage();
    await act('addGate', 'eligibility');
    assert.strictEqual((await act('resolveGate', 'eligibility')).state, 'initializing', 'no ready() was ever asked for');
    assert.strictEqual((await act('ready')).state, 'ready', 'and an ungated ready() arms at once');
  });

  test('FormManager gates > resolving a gate nobody opened fails loud', async () => {
    const act = await formPage();
    await act('addGate', 'eligibility');
    await assert.rejects(act('resolveGate', 'recaptcha'), { message: /resolveGate\("recaptcha"\)/ }, 'the error names the call that was wrong and the gate it could not find');

    // A typo must not have armed the form behind the gate that IS open
    assert.strictEqual((await act('resolveGate', 'eligibility')).state, 'initializing');
    await assert.rejects(act('resolveGate', 'eligibility'), { message: /resolveGate/ }, 'a second resolve of the same gate is the same mistake');
  });

  test('FormManager gates > a gate added after the form armed fails loud', async () => {
    const act = await formPage();
    await act('ready');
    await assert.rejects(act('addGate', 'too-late'), { message: /addGate.*ready/ }, 'the error names the call that was wrong and the state it found');
  });
});
