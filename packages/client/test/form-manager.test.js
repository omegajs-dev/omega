/**
 * FormManager module tests (C4 cp107 — the ONE shared implementation).
 *
 * The module moved here from packages/web/core/js/libs (it always built on
 * client primitives); web/desktop/extension all import
 * `@omega.js/client/modules/form-manager.js` now. Real import under the
 * test DOM shim plus source-shape pins that keep the move honest.
 */
const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { getOmega, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

const SRC_PATH = path.join(__dirname, '..', 'src', 'modules', 'form-manager.js');
const DIST_PATH = path.join(__dirname, '..', 'dist', 'modules', 'form-manager.js');
const SOURCE = fs.readFileSync(SRC_PATH, 'utf8');

describe('form-manager', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let FormManager;

    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      ({ FormManager } = await import(pathToFileURL(DIST_PATH)));
    })()));

    test('FormManager Module > imports under the client runtime and exports the FormManager class', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(typeof FormManager === 'function').toBeTruthy();
      expect(FormManager.name === 'FormManager').toBeTruthy();
    });

    test('FormManager Module > constructor fails loud when the form is missing', async () => {
      await beforeHook();
      await beforeEachHook();
      try {
        new FormManager(getOmega(), '#definitely-not-a-form');
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e.message.includes('Form not found')).toBeTruthy();
      }
    });

    test('FormManager Module > lives on client primitives only — relative imports, no self-name or web-alias refs', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(SOURCE.includes("from './dom.js'"), 'dom module imported relatively').toBeTruthy();
      expect(!SOURCE.includes("from '../index.js'"), 'no instance imported: the form receives omega when built').toBeTruthy();
      expect(!SOURCE.includes('@omega.js/client'), 'no self-name imports (pre-publish safe)').toBeTruthy();
      expect(!SOURCE.includes('__main_assets__'), 'no web-only alias refs survived the move').toBeTruthy();
    });

    test('FormManager Module > keeps the web-era surface: honeypot guard + unsaved-changes unload guard', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(SOURCE.includes('HONEYPOT_SELECTOR')).toBeTruthy();
      expect(SOURCE.includes('warnOnUnsavedChanges')).toBeTruthy();
    });

    test('FormManager Module > ships in dist for consumers (exports map ./modules/*)', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(fs.existsSync(DIST_PATH), 'dist/modules/form-manager.js exists after prepare').toBeTruthy();
    });
  }

  {
    let FormManager;

    let beforeHook2Run;
    const beforeHook2 = () => (beforeHook2Run ||= Promise.resolve().then(() => (async () => {
      ({ FormManager } = await import(pathToFileURL(DIST_PATH)));
    })()));

    // The client suite's DOM shim has no parser, so the form is hand-built: the
    // only surface FormManager touches on it is attributes, listeners and the two
    // querySelector forms. A submit button is what a gate actually guards.
    function makeForm() {
      const attributes = {};
      const $submit = {
        type: 'submit',
        name: '',
        disabled: false,
        matches: () => false,
        addEventListener: () => {},
      };

      const $form = {
        $submit,
        isConnected: true,
        setAttribute: (name, value) => { attributes[name] = String(value); },
        getAttribute: (name) => attributes[name] ?? null,
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: (selector) => (selector.includes('button') ? [$submit] : []),
      };

      return $form;
    }

    test('FormManager gates (#637) > holds ready() until every gate resolves, with the submit control disabled meanwhile', async () => {
      await beforeHook2();
      await beforeEachHook();
      const $form = makeForm();
      const formManager = new FormManager(getOmega(), $form, { autoReady: false });

      formManager.addGate('eligibility');
      formManager.addGate('recaptcha');
      formManager.ready();

      expect(formManager.state === 'initializing', 'a gated ready() leaves the form initializing').toBeTruthy();
      expect($form.$submit.disabled === true, 'and the submit control cannot be pressed').toBeTruthy();

      formManager.resolveGate('eligibility');
      expect(formManager.state === 'initializing', 'one answer is not both answers').toBeTruthy();
      expect($form.$submit.disabled === true).toBeTruthy();

      formManager.resolveGate('recaptcha');
      expect(formManager.state === 'ready', 'the last gate is what arms the form').toBeTruthy();
      expect($form.$submit.disabled === false, 'and the submit control arms with it').toBeTruthy();
    });

    test('FormManager gates (#637) > resolving a gate before ready() is called still leaves the caller in charge of arming', async () => {
      await beforeHook2();
      await beforeEachHook();
      const $form = makeForm();
      const formManager = new FormManager(getOmega(), $form, { autoReady: false });

      formManager.addGate('eligibility');
      formManager.resolveGate('eligibility');

      expect(formManager.state === 'initializing', 'no ready() was ever asked for').toBeTruthy();

      formManager.ready();
      expect(formManager.state === 'ready', 'and an ungated ready() arms at once').toBeTruthy();
    });

    test('FormManager gates (#637) > resolving a gate nobody opened fails loud', async () => {
      await beforeHook2();
      await beforeEachHook();
      const $form = makeForm();
      const formManager = new FormManager(getOmega(), $form, { autoReady: false });

      formManager.addGate('eligibility');

      try {
        formManager.resolveGate('recaptcha');
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e.message.includes('resolveGate'), 'the error names the call that was wrong').toBeTruthy();
        expect(e.message.includes('recaptcha'), 'and the gate it could not find').toBeTruthy();
      }

      // A typo must not have armed the form behind the gate that IS open
      expect(formManager.state === 'initializing').toBeTruthy();

      formManager.resolveGate('eligibility');

      try {
        formManager.resolveGate('eligibility');
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e.message.includes('resolveGate'), 'a second resolve of the same gate is the same mistake').toBeTruthy();
      }
    });

    test('FormManager gates (#637) > a gate added after the form armed fails loud', async () => {
      await beforeHook2();
      await beforeEachHook();
      const $form = makeForm();
      const formManager = new FormManager(getOmega(), $form, { autoReady: false });

      formManager.ready();

      try {
        formManager.addGate('too-late');
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e.message.includes('addGate') && e.message.includes('ready'), 'the error names the call that was wrong and the state it found').toBeTruthy();
      }
    });
  }

  test('FormManager teardown (wave-4 F10) > ships a destroy() that leaves the shared registry, and the beforeunload handler skips disconnected forms', async () => {
    await beforeEachHook();
    expect(SOURCE.includes('destroy()'), 'destroy() method exists').toBeTruthy();
    expect(SOURCE.includes('_instances.delete(this)'), 'destroy leaves the shared instance Set').toBeTruthy();
    expect(SOURCE.includes('isConnected'), 'shared beforeunload handler skips forms no longer in the DOM').toBeTruthy();
  });
});
