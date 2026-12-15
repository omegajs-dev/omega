/**
 * triggers tests: the ONE click-trigger registry, over real elements and real
 * clicks. A click the registry takes is one whose default is prevented and which
 * never reaches the window behind the document.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage } = require('../lib/door.js');

const modules = { watch: path.join(__dirname, '..', 'lib', 'page', 'watch.js') };

/** A page holding <html>, whose <clicked> selectors are clicked in turn once <register> has run there. */
async function clicked(html, register, ...selectors) {
  const { call } = await clientPage({ html, modules });
  await call(register);
  return call((loaded, asked) => {
    const reached = [];
    window.addEventListener('click', (event) => reached.push(event.target.id));
    return asked.map((selector) => {
      const $target = document.querySelector(selector);
      reached.length = 0;
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      $target.dispatchEvent(event);
      return { prevented: event.defaultPrevented, stopped: reached.length === 0, ran: window.ran.splice(0) };
    });
  }, selectors);
}

describe('triggers', () => {
  test('triggers > registers a handler and arms exactly one document listener', async () => {
    const { call } = await clientPage({ modules });
    const armed = await call(({ omega, watch }) => {
      const listeners = watch.callsOf(document, 'addEventListener');
      const counts = [];
      for (const name of ['demo', 'other']) {
        omega.triggers.register(name, () => {});
        counts.push(listeners.filter(([type]) => type === 'click').length);
      }
      return counts;
    });
    assert.deepStrictEqual(armed, [1, 1], 'a second registration reuses the ONE listener');
  });

  test('triggers > dispatches to the handler for a click INSIDE the trigger element (closest)', async () => {
    const [seen] = await clicked('<button id="out" class="btn omega-signout"><i class="fa-solid"></i></button>', ({ omega }) => {
      window.ran = [];
      omega.triggers.register('signout', (event, element) => window.ran.push([event.type, event.target.tagName, element.id]));
    }, 'i');

    assert.deepStrictEqual(seen.ran, [['click', 'I', 'out']], 'the handler gets the event and the TRIGGER element, not the click target');
    assert.deepStrictEqual([seen.prevented, seen.stopped], [true, true], 'the framework owns the click: default suppressed, propagation stopped');
  });

  test('triggers > answers `omega-<name>` only: an unregistered class is ignored', async () => {
    // The legacy name, and a bare name without the prefix: neither is a trigger.
    const html = ['uj-password-toggle', 'password-toggle', 'btn', 'omega-password-toggle'].map((name) => `<p class="${name}"></p>`).join('');
    const seen = await clicked(html, ({ omega }) => {
      window.ran = [];
      omega.triggers.register('password-toggle', () => window.ran.push('ran'));
    }, '.uj-password-toggle', '.password-toggle', '.btn', '.omega-password-toggle');

    const ignored = { prevented: false, stopped: false, ran: [] };
    assert.deepStrictEqual(seen, [ignored, ignored, ignored, { prevented: true, stopped: true, ran: ['ran'] }]);
  });

  test('triggers > re-registering a name REPLACES the handler and warns (never stacks)', async () => {
    const { call } = await clientPage({ html: '<p class="omega-replaceme"></p>', modules });
    const seen = await call(({ omega, watch }) => {
      const ran = [];
      const warnings = watch.callsOf(console, 'warn');
      omega.triggers.register('replaceme', () => ran.push('first'));
      const fresh = warnings.length;
      omega.triggers.register('replaceme', () => ran.push('second'));
      document.querySelector('p').click();
      return { ran, fresh, warnings: warnings.map((args) => args.join(' ')) };
    });

    assert.strictEqual(seen.fresh, 0, 'a fresh name warns about nothing');
    assert.strictEqual(seen.warnings.length, 1, 'the replacement warns');
    assert.match(seen.warnings[0], /Trigger "replaceme" re-registered/);
    assert.deepStrictEqual(seen.ran, ['second'], 'only the new handler ran');
  });

  test('triggers > rejects a non-function handler', async () => {
    const { call } = await clientPage();
    await assert.rejects(call(({ omega }) => omega.triggers.register('bogus', 'nope')), { message: /needs a handler function/ });
  });

  test('triggers > a throwing handler is logged, never allowed to break the others', async () => {
    const { call } = await clientPage({ html: '<p class="omega-boom omega-fine"></p>', modules });
    const seen = await call(({ omega, watch }) => {
      let sibling = 0;
      const errors = watch.callsOf(console, 'error');
      omega.triggers.register('boom', () => { throw new Error('handler exploded'); });
      omega.triggers.register('fine', () => { sibling += 1; });
      document.querySelector('p').click();
      return { sibling, errors: errors.map((args) => args.join(' ')) };
    });

    assert.strictEqual(seen.sibling, 1, 'the sibling trigger on the same element still ran');
    assert.strictEqual(seen.errors.length, 1);
    assert.match(seen.errors[0], /Trigger "boom" failed/);
  });
});
