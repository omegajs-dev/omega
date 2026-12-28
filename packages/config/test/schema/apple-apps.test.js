/**
 * apple-apps.js: the list of the apps a brand has at Apple. Each entry is filled in from the
 * keys beside the list and from the brand's targets, so every reader (the identifiers, the push
 * keys, the senders) asks one function who an app is, where it is sent to, and who sends.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { validateConfig } = require('../../src/index.js');
const { appleApps, pushEnvironments } = require('../../src/apple-apps.js');

const BACKEND = { api: { type: 'backend' } };
const DESKTOP = { app: { type: 'desktop' } };
const WEBSITE = { web: { type: 'web' } };

/** A brand with these `certificates.providers.apple` keys and these targets. */
function brandWith(apple, targets = { ...BACKEND, ...DESKTOP }) {
  return { brand: { id: 'my-app', name: 'My App' }, targets, certificates: { providers: { apple: { bundleIdPrefix: 'com.acme', ...apple } } } };
}

const errorsOf = (apple, targets) => validateConfig(brandWith(apple, targets)).errors;

/** The environments an app is sent to, by name, so no case leans on their order. */
const topicsOf = (config, options) => Object.fromEntries(pushEnvironments(config, options).map(({ environment, topic }) => [environment, topic]));

/** One field of each listed app, by its bundle id. */
const fieldOf = (config, field) => Object.fromEntries(appleApps(config).map((app) => [app.bundleId, app[field]]));

describe('apple-apps', () => {
  test('an entry with no bundleId, one with an unknown field and one with an unknown environment fail the load, one line each by its place', () => {
    const errors = errorsOf({
      apps: [
        { push: ['sandbox'] },
        { bundleId: 'com.acme.phone', topic: 'com.acme.phone' },
        { bundleId: 'com.acme.watch', push: ['development'] },
        { bundleId: 'com.acme.whole', name: 'Whole', capabilities: ['APPLE_ID_AUTH'], push: ['sandbox', 'production'], pushFrom: ['backend', 'desktop'] },
      ],
    });

    assert.deepStrictEqual(errors.map((line) => /certificates\.providers\.apple\.apps\[(\d+)\]/.exec(line)?.[1]).sort(), ['0', '1', '2'], errors.join('\n'));
    const naming = (word) => errors.find((line) => line.includes(word));
    assert.match(naming('bundleId') || '', /apps\[0\]/);
    assert.match(naming('topic') || '', /apps\[1\]/);
    assert.match(naming('development') || '', /apps\[2\]/);
  });

  test('two apps that name one environment and one that names the other are asked for each environment once, by the first app that names it', () => {
    const config = brandWith({
      apps: [
        { bundleId: 'com.acme.phone', push: ['sandbox'] },
        { bundleId: 'com.acme.watch', push: ['sandbox'], pushFrom: ['desktop'] },
        { bundleId: 'com.acme.tablet', push: ['production'], pushFrom: ['desktop'] },
      ],
    });

    assert.strictEqual(pushEnvironments(config).length, 2);
    assert.deepStrictEqual(topicsOf(config), { sandbox: 'com.acme.phone', production: 'com.acme.tablet' });
    // What one sender sends to is read off its own apps alone
    assert.deepStrictEqual(topicsOf(config, { from: 'desktop' }), { sandbox: 'com.acme.watch', production: 'com.acme.tablet' });
    assert.deepStrictEqual(topicsOf(config, { from: 'backend' }), { sandbox: 'com.acme.phone' });
  });

  test('an entry takes the brand\'s capabilities unless it names its own, and an app that is sent to gets Push Notifications', () => {
    const config = brandWith({
      capabilities: ['APPLE_ID_AUTH'],
      apps: [
        { bundleId: 'com.acme.quiet' },
        { bundleId: 'com.acme.phone', capabilities: [], push: ['sandbox'] },
        { bundleId: 'com.acme.watch', push: ['sandbox'] },
      ],
    });

    assert.deepStrictEqual(fieldOf(config, 'capabilities'), {
      'com.acme.quiet': ['APPLE_ID_AUTH'],
      'com.acme.phone': ['PUSH_NOTIFICATIONS'],
      'com.acme.watch': ['APPLE_ID_AUTH', 'PUSH_NOTIFICATIONS'],
    });
    assert.deepStrictEqual(fieldOf(config, 'name'), { 'com.acme.quiet': 'My App', 'com.acme.phone': 'My App', 'com.acme.watch': 'My App' });
  });

  test('a push beside the list makes the brand\'s own identifier the first app, and an entry with none of its own takes it', () => {
    const apple = {
      push: ['production'],
      apps: [{ bundleId: 'com.acme.phone' }, { bundleId: 'com.acme.watch', push: ['sandbox'] }],
    };
    const config = brandWith(apple);

    assert.deepStrictEqual(appleApps(config).map(({ bundleId, push }) => [bundleId, push]), [
      ['com.acme.my.app', ['production']],
      ['com.acme.phone', ['production']],
      ['com.acme.watch', ['sandbox']],
    ]);
    assert.deepStrictEqual(topicsOf(config), { production: 'com.acme.my.app', sandbox: 'com.acme.watch' });

    // The app an installed copy is signed as is the one Apple delivers to
    const declared = brandWith(apple, { app: { type: 'desktop', app: { appId: 'com.acme.oldapp' } } });
    assert.strictEqual(topicsOf(declared).production, 'com.acme.oldapp');
  });

  // With no app of its own to sign there is nobody to send to under the brand's own identifier
  test('a push beside the list makes the brand\'s own identifier an app only where a desktop or mobile target signs with it, and a listed app takes it all the same', () => {
    for (const targets of [WEBSITE, BACKEND, { phone: { type: 'custom' } }]) {
      const alone = brandWith({ push: ['sandbox'] }, targets);
      assert.deepStrictEqual({ apps: appleApps(alone), keys: pushEnvironments(alone) }, { apps: [], keys: [] }, JSON.stringify(targets));

      const listing = brandWith({ push: ['sandbox'], apps: [{ bundleId: 'com.acme.phone' }] }, targets);
      assert.deepStrictEqual(fieldOf(listing, 'push'), { 'com.acme.phone': ['sandbox'] }, JSON.stringify(targets));
    }

    for (const type of ['desktop', 'mobile']) {
      assert.deepStrictEqual(fieldOf(brandWith({ push: ['sandbox'] }, { app: { type } }), 'push'), { 'com.acme.my.app': ['sandbox'] }, type);
    }
  });

  test('one identifier listed twice fails the load by its name', () => {
    const errors = errorsOf({ apps: [{ bundleId: 'com.acme.phone', push: ['sandbox'] }, { bundleId: 'com.acme.watch' }, { bundleId: 'com.acme.phone' }] });

    assert.strictEqual(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], /com\.acme\.phone/);
  });

  test('an entry that names no sender is sent to from the backend whatever its name, else from the desktop app, else from nobody', () => {
    const senders = (targets) => {
      const config = brandWith({ apps: [{ bundleId: 'com.acme.phone', push: ['sandbox'] }] }, targets);

      return {
        filledIn: appleApps(config)[0].pushFrom,
        sending: ['backend', 'desktop'].filter((from) => pushEnvironments(config, { from }).length > 0),
        kept: Object.keys(topicsOf(config)),
      };
    };

    assert.deepStrictEqual(senders({ ...BACKEND, ...DESKTOP }), { filledIn: ['backend'], sending: ['backend'], kept: ['sandbox'] });
    assert.deepStrictEqual(senders({ ...DESKTOP, ...WEBSITE }), { filledIn: ['desktop'], sending: ['desktop'], kept: ['sandbox'] });
    assert.deepStrictEqual(senders(WEBSITE), { filledIn: [], sending: [], kept: ['sandbox'] });
  });

  test('a sender that is none, or a backend the brand has not, fails the load naming the entry and the two that may send', () => {
    const phone = (pushFrom) => ({ apps: [{ bundleId: 'com.acme.phone', push: ['sandbox'], pushFrom }] });

    for (const [apple, targets, place] of [
      [phone(['web']), { ...BACKEND, ...WEBSITE }, 'certificates.providers.apple.apps[0]'],
      [phone(['backend']), DESKTOP, 'certificates.providers.apple.apps[0]'],
      [{ push: ['sandbox'], pushFrom: ['extension'] }, BACKEND, 'certificates.providers.apple.pushFrom'],
      [{ push: ['sandbox'], pushFrom: ['backend'] }, DESKTOP, 'certificates.providers.apple.pushFrom'],
    ]) {
      const errors = errorsOf(apple, targets);

      assert.strictEqual(errors.length, 1, errors.join('\n'));
      for (const word of [place, 'backend', 'desktop']) assert.ok(errors[0].includes(word), `${word}: ${errors[0]}`);
    }
  });

  test('a brand whose only target is its own may send from the owner\'s computers', () => {
    const phone = { apps: [{ bundleId: 'com.acme.phone', push: ['sandbox'], pushFrom: ['desktop'] }] };

    assert.deepStrictEqual(errorsOf(phone, { phone: { type: 'custom' } }), []);
  });
});
