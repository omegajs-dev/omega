/**
 * FormManager module tests: the ONE shared implementation, imported by
 * web/desktop/extension as `@omega.js/client/modules/form-manager.js`. Its
 * behavior runs over a real form; the source-shape pins keep it shared.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describe, test, clientPage, PAGE_CONFIG, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');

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

  for (const [what, query] of [
    ['a parameter whose name has a quote in it', 'a%22b=1'],
    ['a parameter for a file field', 'scan=scan.pdf'],
  ]) {
    test(`FormManager Module > ${what} stops nothing: the form fills from the rest of the address and can be sent`, async () => {
      const { call } = await clientPage({
        url: `https://brand.test/contact?${query}&name=Ada&topic=print`,
        html: `<form id="form"><input name="name"><input type="file" name="scan">
          <input type="checkbox" name="topic" value="print"><input type="checkbox" name="topic" value="web">
          <button type="submit" disabled>Send</button></form>`,
        modules: { forms: SRC_PATH, watch: WATCH },
      });
      const seen = await call(async ({ omega, forms, watch }) => {
        const form = new forms.FormManager(omega, '#form');
        await watch.until(() => form.state === 'ready');
        return { data: form.getData(), isHeld: document.querySelector('button').disabled };
      });

      assert.deepStrictEqual(seen, { data: { name: 'Ada', scan: '', topic: { print: true, web: false } }, isHeld: false });
    });
  }

  test('FormManager errors > a refusal of a field the form has not, its name with a quote in it, marks the others and gives the form back', async () => {
    const { call } = await clientPage({
      html: '<form id="form"><div><input name="title"></div><button type="submit">Save</button></form>',
      modules: { forms: SRC_PATH, watch: WATCH },
    });
    const seen = await call(async ({ omega, forms, watch }) => {
      const form = new forms.FormManager(omega, '#form');
      const told = watch.callsOf(omega.utilities, 'showNotification');
      form.on('submit', () => form.throwFieldErrors({ 'a"b': 'No such field', title: 'Taken' }));
      await watch.until(() => form.state === 'ready');
      document.querySelector('button').click();
      await watch.until(() => told.length === 1);
      return { wrong: [...document.querySelectorAll('.is-invalid')].map(({ name }) => name), isHeld: document.querySelector('button').disabled };
    });

    assert.deepStrictEqual(seen, { wrong: ['title'], isHeld: false });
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

  // ---- What a development build prints ----------------------------------------

  // A letter that stands nowhere else in what the page prints, so the first one typed shows as well
  const SECRET = 'ΩΩΩ';

  /**
   * A form of an email address and one more field, filled in letter by letter and sent, on a
   * development build's page.
   * @param {string} field - The other field's markup.
   * @param {{typed?: string, eye?: boolean}} [options] - What goes in it, and whether its eye button was
   *   pressed first, which makes a text field of it.
   * @returns {Promise<{lines: string[], submitting: object, sent: object}>} Every console line with its
   *   objects written out, the data its `Submitting` line shows, and what the `submit` handler got.
   */
  async function printedForm(field, { typed = SECRET, eye = false } = {}) {
    const { call, page } = await clientPage({
      html: `<form id="form"><input type="email" name="email">${field}<button type="submit">Send</button></form>`,
      modules: { forms: SRC_PATH, watch: WATCH },
    });
    await call(async ({ omega, forms, watch }, isShown) => {
      window.printed = ['log', 'info', 'warn', 'error', 'debug'].map((method) => watch.callsOf(console, method));
      window.form = new forms.FormManager(omega, '#form');
      window.form.on('submit', ({ data }) => { window.sent = data; });
      if (isShown) document.querySelector('[type="password"]').type = 'text';
      await watch.until(() => window.form.state === 'ready');
    }, eye);
    await page.type('[name="email"]', 'ada@brand.test');
    if (typed) await page.type('input:not([name="email"])', typed);
    await page.click('button');

    return call(async ({ watch }) => {
      await watch.until(() => window.sent);
      const calls = window.printed.flat();
      const [, , { data: submitting }] = calls.find(([, line]) => line === 'Submitting');
      return { lines: calls.map((args) => JSON.stringify(args)), submitting, sent: window.sent };
    });
  }

  for (const [named, field, options, submitting] of [
    ['a password', '<input type="password" name="password">', {}, { password: '[hidden]' }],
    ['a password its eye button shows', '<input type="password" name="password">', { eye: true }, { password: '[hidden]' }],
    ['a password inside another value', '<input type="password" name="user.password">', {}, { user: { password: '[hidden]' } }],
    ['a password field of any other name', '<input type="password" name="pin">', {}, { pin: '[hidden]' }],
  ]) {
    test(`FormManager console > ${named} stands in no line, and the email address beside it does`, async () => {
      const printed = await printedForm(field, options);

      assert.deepStrictEqual(printed.lines.filter((line) => line.includes(SECRET[0])), []);
      assert.deepStrictEqual(printed.submitting, { email: 'ada@brand.test', ...submitting });
      assert.ok(printed.lines.some((line) => line.includes('"Change"') && line.includes('"value":"ada@brand.test"')), 'and so does the line of its own change');
    });
  }

  test('FormManager console > a password nobody typed shows as empty', async () => {
    const { submitting } = await printedForm('<input type="password" name="password">', { typed: '' });

    assert.deepStrictEqual(submitting, { email: 'ada@brand.test', password: '' });
  });

  test('FormManager console > the submit handler gets the password itself', async () => {
    const { sent } = await printedForm('<input type="password" name="password">');

    assert.deepStrictEqual(sent, { email: 'ada@brand.test', password: SECRET });
  });

  // ---- The next person on the same page ---------------------------------------

  const FIELDS = `<div><input name="email" required></div><div><input name="phone" value="555"></div>
    <select name="topic"><option value="sales">Sales</option><option value="support">Support</option></select>
    <label><input type="checkbox" name="news"> News</label>`;
  const AS_BUILT = { email: '', phone: '555', topic: 'sales', news: false };

  /**
   * A form on a page people come and go on, nobody at first. No Firebase names them: each account
   * lands as the case says.
   * @param {object} [options] - The FormManager's own.
   * @returns {Promise<object>} The page, with `lands(name, plan)`, an account or with null a sign-out, `read()`,
   *   what the form holds and says, and `send()`, one press of its button by a person at it.
   */
  async function sharedForm(options = {}) {
    const opened = await clientPage({
      html: `<form id="form" novalidate>${FIELDS}<button type="submit">Send</button></form>`,
      modules: { forms: SRC_PATH, watch: WATCH },
      config: { ...PAGE_CONFIG, backend: false },
      routes: { '/next': { body: '' } },
    });
    const { call } = opened;
    const lands = (name, plan = 'basic') => call(({ omega }, person, id) => {
      omega.auth.begin(person)({ document: person ? { subscription: { product: { id }, status: 'active' } } : {} });
    }, name && { uid: name, email: `${name}@brand.test` }, plan);

    await lands(null);
    await call(async ({ omega, forms, watch }, given) => {
      const form = new forms.FormManager(omega, '#form', given);
      window.sent = [];
      window.form = form;
      form.on('submit', async ({ data }) => {
        window.sent.push(data.email);
        return window.answer;
      });
      if (form.config.autoReady) await watch.until(() => form.state === 'ready');
    }, options);

    return {
      ...opened,
      lands,
      read: () => call(() => {
        const { email, phone, topic, news } = document.querySelector('form').elements;
        const $button = document.querySelector('button');
        return {
          fields: { email: email.value, phone: phone.value, topic: topic.value, news: news.checked },
          wrong: document.querySelectorAll('.is-invalid, [aria-invalid]').length,
          button: { says: $button.textContent, isHeld: $button.disabled },
          state: window.form.state,
        };
      }),
      send: () => call(() => {
        const $button = document.querySelector('button');
        $button.focus();
        $button.click();
      }),
      ends: (state) => call(async ({ watch }, wanted) => { await watch.until(() => window.form.state === wanted); }, state),
    };
  }

  const READY = { button: { says: 'Send', isHeld: false }, state: 'ready' };

  for (const [named, leaves] of [['over the last one', () => {}], ['once the last one has signed out', ({ lands }) => lands(null)]]) {
    test(`FormManager people > somebody who signs in ${named} finds the form as built, no error on it and no question at the page's end`, async (t) => {
      const form = await sharedForm();
      const asked = [];
      form.page.on('dialog', (dialog) => {
        asked.push(dialog.type());
        dialog.accept();
      });
      await form.lands('ada');
      // Typed, since the browser asks only for a page somebody has typed in
      await form.page.type('[name="phone"]', '1');
      await form.call(() => {
        document.querySelector('[name="topic"]').value = 'support';
        document.querySelector('[name="news"]').click();
      });
      await form.send();
      await t.waitFor(async () => assert.notStrictEqual((await form.read()).wrong, 0, 'the premise: the empty field is wrong'), { timeout: SPAWN_TIMEOUT });

      await leaves(form);
      await form.lands('bob');

      assert.deepStrictEqual(await form.read(), { fields: AS_BUILT, wrong: 0, ...READY });
      await form.call(() => { location.href = '/next'; });
      await t.waitFor(() => assert.strictEqual(form.requests('/next').length, 1), { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(asked, []);
    });
  }

  test('FormManager people > the words of a visitor stay for whoever signs in, and theirs through a new plan, a sign-out and their return', async () => {
    const { page, lands, read } = await sharedForm();
    await page.type('[name="email"]', 'visitor');

    for (const [name, plan] of [['ada'], ['ada', 'pro'], [null], ['ada']]) {
      await lands(name, plan);
      assert.strictEqual((await read()).fields.email, 'visitor', `${name} on ${plan ?? 'basic'}`);
    }
  });

  test('FormManager people > a form somebody has sent for good is open for the next person, its button in its own words', async () => {
    const { page, call, lands, read, send, ends } = await sharedForm({ allowResubmit: false, submittedText: 'Thank you!' });
    await lands('ada');
    await page.type('[name="email"]', 'a');
    await send();
    await ends('submitted');

    await lands('bob');

    assert.deepStrictEqual(await read(), { fields: AS_BUILT, wrong: 0, ...READY });
    assert.strictEqual(await call(() => document.querySelector('form').textContent.includes('Thank you!')), false, 'nor does a line that only a screen reader reads say it');
    await page.type('[name="email"]', 'b');
    await send();
    await ends('submitted');
    assert.deepStrictEqual(await call(() => window.sent), ['a', 'b']);
  });

  test('FormManager people > a form that is being sent as somebody else signs in ends ready for them', async () => {
    const { page, call, lands, read, send } = await sharedForm({ allowResubmit: false, submittedText: 'Thank you!' });
    await lands('ada');
    await page.type('[name="email"]', 'a');
    await call(() => { window.answer = new Promise((resolve) => { window.answers = resolve; }); });
    await send();
    await call(async ({ watch }) => { await watch.until(() => window.sent.length === 1); });

    await lands('bob');
    await call(async ({ watch }) => {
      window.answers();
      await watch.until(() => window.form.state !== 'submitting');
      await watch.turn();
    });

    assert.deepStrictEqual(await read(), { fields: AS_BUILT, wrong: 0, ...READY });
  });

  test('FormManager people > a form that a gate holds stays held as somebody else signs in, until the gate opens', async () => {
    const { call, lands, read } = await sharedForm({ autoReady: false });
    await call(() => { window.form.addGate('eligibility').ready(); });
    await lands('ada');

    await lands('bob');

    const { button, state } = await read();
    assert.deepStrictEqual({ isHeld: button.isHeld, state }, { isHeld: true, state: 'initializing' });
    await call(() => { window.form.resolveGate('eligibility'); });
    assert.strictEqual((await read()).state, 'ready');
  });

  test('FormManager people > a listener set before the form was built fills it for the next person, and what it filled stays', async () => {
    const { call } = await clientPage({ html: `<form id="form">${FIELDS}<button type="submit">Send</button></form>`, modules: { forms: SRC_PATH }, config: { ...PAGE_CONFIG, backend: false } });
    const values = await call(({ omega, forms }) => {
      const $email = document.querySelector('[name="email"]');
      omega.auth.listen(({ user }) => { $email.value = user.email ?? ''; });
      new forms.FormManager(omega, '#form');
      return ['ada', 'bob'].map((uid) => {
        omega.auth.begin({ uid, email: `${uid}@brand.test` })({ document: {} });
        return $email.value;
      });
    });

    assert.deepStrictEqual(values, ['ada@brand.test', 'bob@brand.test']);
  });

  /** A form whose submit is on its way: `answers()` and `refuses(error)` of the page's window end it. */
  async function sendingForm(options) {
    const opened = await sharedForm(options);
    await opened.page.type('[name="email"]', 'a');
    await opened.call(() => { window.answer = new Promise((resolve, reject) => { Object.assign(window, { answers: resolve, refuses: reject }); }); });
    await opened.send();
    await opened.call(async ({ watch }) => { await watch.until(() => window.sent.length === 1); });
    return opened;
  }

  test('FormManager Module > reset() opens a form that is being sent', async () => {
    const { call, read } = await sendingForm();

    await call(() => { window.form.reset(); });

    assert.deepStrictEqual(await read(), { fields: AS_BUILT, wrong: 0, ...READY });
  });

  for (const [what, ends] of [
    ['the answer', () => { window.answers(); }],
    ['the refusal', () => { window.refuses(new Error('Refused')); }],
  ]) {
    test(`FormManager Module > ${what} to a submit changes nothing of a form that reset() has opened for the next record`, async () => {
      const { page, call, read } = await sendingForm({ allowResubmit: false });

      // Held until that record is in, as a page holds a form that it fills
      await call(() => {
        window.form.reset();
        window.form._setState('initializing');
        window.form.addGate('record').ready();
      });
      await page.type('[name="email"]', 'next');
      await call(ends);
      await call(({ watch }) => watch.turn());

      const { fields, button, state } = await read();
      assert.deepStrictEqual({ email: fields.email, button, state }, { email: 'next', button: { says: 'Send', isHeld: true }, state: 'initializing' });
    });
  }

  test('FormManager Module > a refusal that comes once the next record\'s own check has marked a field takes no mark away and sets none', async () => {
    const { call, send } = await sendingForm();
    const wrong = () => call(() => [...document.querySelectorAll('.is-invalid')].map(({ name }) => name));
    await call(() => { window.form.reset(); });
    await send();
    assert.deepStrictEqual(await wrong(), ['email'], 'the premise: the next record lacks what the form requires');

    await call(async ({ watch }) => {
      try {
        window.form.throwFieldErrors({ phone: 'Taken' });
      } catch (error) {
        window.refuses(error);
      }
      await watch.turn();
    });

    assert.deepStrictEqual(await wrong(), ['email']);
  });

  test('FormManager Module > a form that empties itself once it is sent (resetOnSuccess) shows no name of the file it had', async () => {
    const { call } = await clientPage({
      html: `<form id="form">
        <div data-file-drop><input type="file" name="scan"><span data-file-drop-name>No file selected</span></div>
        <button type="submit">Send</button>
      </form>`,
      modules: { forms: SRC_PATH, watch: WATCH },
    });
    const seen = await call(async ({ omega, forms, watch }) => {
      const form = new forms.FormManager(omega, '#form', { resetOnSuccess: true });
      const sent = [];
      form.on('submit', ({ data }) => { sent.push(data); });
      await watch.until(() => form.state === 'ready');
      const $file = document.querySelector('[name="scan"]');
      const chosen = new DataTransfer();
      chosen.items.add(new File(['x'], 'scan.pdf'));
      $file.files = chosen.files;
      $file.dispatchEvent(new Event('change', { bubbles: true }));
      const says = () => document.querySelector('[data-file-drop-name]').textContent;
      const before = says();

      document.querySelector('button').click();
      await watch.until(() => sent.length === 1 && form.state === 'ready');
      return { before, after: says(), files: $file.files.length };
    });

    assert.deepStrictEqual(seen, { before: 'scan.pdf', after: 'No file selected', files: 0 });
  });

  test('FormManager Module > a submit handler that answers `false` has saved nothing: the words stay, the page asks before it is left, and the form can be sent', async () => {
    const { page, call, read, send, ends } = await sharedForm({ allowResubmit: false, resetOnSuccess: true });
    const asks = () => call(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    const sent = (count) => call(({ watch }, times) => watch.until(() => window.sent.length === times), count);
    await call(() => { window.answer = false; });
    await page.type('[name="email"]', 'a');

    await send();
    await sent(1);
    await ends('ready');
    assert.deepStrictEqual(await read(), { fields: { ...AS_BUILT, email: 'a' }, wrong: 0, ...READY });
    assert.strictEqual(await asks(), true);

    await call(() => { window.answer = true; });
    await send();
    await sent(2);
    await ends('submitted');
    assert.deepStrictEqual((await read()).fields, AS_BUILT);
    assert.strictEqual(await asks(), false);
  });

  test('FormManager Module > reset() opens a form again that was sent for good', async () => {
    const { page, call, read, send, ends } = await sharedForm({ allowResubmit: false, submittedText: 'Thank you!' });
    await page.type('[name="email"]', 'a');
    await send();
    await ends('submitted');

    await call(() => { window.form.reset(); });

    assert.deepStrictEqual(await read(), { fields: AS_BUILT, wrong: 0, ...READY });
    await page.type('[name="email"]', 'b');
    await send();
    await ends('submitted');
    assert.deepStrictEqual(await call(() => window.sent), ['a', 'b']);
  });
});
