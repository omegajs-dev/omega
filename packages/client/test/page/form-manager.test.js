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
const WATCH = path.join(__dirname, '..', 'lib', 'page', 'watch.js');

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
      modules: { forms: SRC_PATH, watch: WATCH },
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

  test('FormManager errors > a field with an error is announced as wrong with its text beside its own help, and is right again once it is typed in', async () => {
    const { call, page } = await clientPage({
      html: `<form id="form" novalidate>
        <div><p id="help">Eight letters or more.</p><input name="password" aria-describedby="help" required></div>
        <div><label><input type="radio" name="plan" value="a" required> A</label></div>
        <button type="submit">Send</button>
      </form>`,
      modules: { forms: SRC_PATH, watch: WATCH },
    });
    const spoken = () => call(() => Object.fromEntries(['password', 'plan'].map((name) => {
      const $field = document.querySelector(`[name="${name}"]`);
      const ids = ($field.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
      return [name, { invalid: $field.getAttribute('aria-invalid'), described: ids.map((id) => document.getElementById(id).textContent) }];
    })));

    await call(async ({ omega, forms, watch }) => {
      const form = new forms.FormManager(omega, '#form');
      await watch.until(() => form.state === 'ready');
      document.querySelector('button').click();
      await watch.until(() => document.querySelector('.is-invalid'));
    });
    assert.deepStrictEqual(await spoken(), {
      password: { invalid: 'true', described: ['Eight letters or more.', 'This field is required'] },
      // A radio takes no `aria-invalid`: the group has the state, and here it has no element of its own
      plan: { invalid: null, described: ['This field is required'] },
    });

    await page.type('[name="password"]', 'a');
    await page.click('[name="plan"]');
    assert.deepStrictEqual(await spoken(), {
      password: { invalid: null, described: ['Eight letters or more.'] },
      plan: { invalid: null, described: [] },
    });
  });

  test('FormManager errors > a reset form says nothing more of what was wrong', async () => {
    const { call } = await clientPage({
      html: '<form id="form" novalidate><div><input name="title" required></div><button type="submit">Save</button></form>',
      modules: { forms: SRC_PATH, watch: WATCH },
    });
    const wrong = await call(async ({ omega, forms, watch }) => {
      const form = new forms.FormManager(omega, '#form');
      const $title = document.querySelector('[name="title"]');
      const said = () => [$title.getAttribute('aria-invalid'), $title.classList.contains('is-invalid'), document.querySelector('form').innerText.includes('This field is required')];
      await watch.until(() => form.state === 'ready');
      document.querySelector('button').click();
      await watch.until(() => document.querySelector('.is-invalid'));
      const before = said();
      form.reset();
      return { before, after: said() };
    });

    assert.deepStrictEqual(wrong, { before: ['true', true, true], after: [null, false, false] });
  });

  /**
   * A form pressed by keyboard, whose work ends when the case calls `end`: with an error's
   * message, with `{ field: message }`, or with nothing. `focus()` names what holds the focus,
   * and `moveFocus(id)` has the form move it, as its `submit` handler does.
   */
  async function pressedForm(options = {}) {
    const { call, page } = await clientPage({
      html: `<form id="form"><input name="email" value="a@brand.test"><button type="submit" id="send">Send</button></form>
        <a href="#" id="after">After</a><a href="#" id="elsewhere">Elsewhere</a>`,
      modules: { forms: SRC_PATH, watch: WATCH },
    });
    await call(async ({ omega, forms, watch }, given) => {
      const form = new forms.FormManager(omega, '#form', given);
      window.form = form;
      form.on('submit', async () => {
        const failed = await new Promise((resolve) => { window.end = resolve; });
        if (typeof failed === 'string') throw new Error(failed);
        if (failed) form.throwFieldErrors(failed);
      });
      await watch.until(() => form.state === 'ready');
    }, options);
    await page.focus('#send');
    await page.keyboard.press('Enter');
    // The browser takes the focus off a disabled button a frame later, before the work ends
    await call(async ({ watch }) => { await watch.until(() => window.end && document.activeElement === document.body); });

    return {
      page,
      end: (failed) => call(async ({ watch }, how) => {
        window.end(how);
        await watch.until(() => window.form.state !== 'submitting');
        await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
      }, failed),
      moveFocus: (id) => call((loaded, to) => window.form.moveFocus(document.getElementById(to)), id),
      focus: () => call(() => ({ on: document.activeElement.id || document.activeElement.name || document.activeElement.localName, says: document.activeElement.textContent })),
    };
  }

  for (const [named, failed, on] of [
    ['one that worked and can be sent again: the button', null, 'send'],
    ['one that failed: the button', 'The server is down', 'send'],
    ['a value the server refused: its field', { email: 'No such account' }, 'email'],
  ]) {
    test(`FormManager focus > after ${named} has the focus again`, async () => {
      const { end, focus } = await pressedForm();
      await end(failed);

      assert.strictEqual((await focus()).on, on);
    });
  }

  test('FormManager focus > a form that ends "submitted" puts the focus on what it says, and Tab goes on after the form', async () => {
    const { end, focus, page } = await pressedForm({ allowResubmit: false, submittedText: 'Thank you!' });
    await end(null);

    assert.strictEqual((await focus()).says, 'Thank you!');
    await page.keyboard.press('Tab');
    assert.strictEqual((await focus()).on, 'after');
  });

  for (const [named, options, failed] of [
    ['is sent for good', { allowResubmit: false }, null],
    ['can be sent again', {}, null],
    ['came back with a refused value', {}, { email: 'No such account' }],
  ]) {
    test(`FormManager focus > a focus the person moved while the form worked stays where it is when the form ${named}`, async () => {
      const { end, focus, page } = await pressedForm(options);
      await page.focus('#after');
      await end(failed);

      assert.strictEqual((await focus()).on, 'after');
    });
  }

  test('FormManager focus > moveFocus() puts it on what took the form\'s place, where it stays, and leaves one the person has moved alone', async () => {
    const { end, focus, moveFocus } = await pressedForm();
    await moveFocus('after');
    await end(null);
    assert.strictEqual((await focus()).on, 'after');

    const moved = await pressedForm();
    await moved.page.focus('#elsewhere');
    await moved.moveFocus('after');
    assert.strictEqual((await moved.focus()).on, 'elsewhere');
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
