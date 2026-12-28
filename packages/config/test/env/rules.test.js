/**
 * Unit tests for @omega.js/config's named env rules: the small set every
 * `requiredWhen` and `askedWhen` in the env schema is written with. A rule is
 * a function of the brand's config that answers true or false; each one here
 * meets a config that makes it hold and one that does not.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { holds, onUnlessOff, marketingOn, emailRoleOn, chosen, hasTarget, realProject, sendsPush, ships, signsWith, all, any } = require('../../src/env-when.js');
const { onlyWhenOn } = require('../../src/switches.js');
const { missingEnvKeys, setAtPath } = require('../../src/index.js');

const DESKTOP = { targets: { desktop: { type: 'desktop' } } };

describe('env-when', () => {
  test('holds(path): a value at the path holds, an absent or empty one does not', () => {
    const rule = holds('captcha.providers.recaptcha.siteKey');

    assert.strictEqual(rule({ captcha: { providers: { recaptcha: { siteKey: '6Lc-abc' } } } }), true);
    assert.strictEqual(rule({}), false);
    assert.strictEqual(rule({ captcha: { providers: { recaptcha: {} } } }), false);
    assert.strictEqual(rule({ captcha: { providers: { recaptcha: { siteKey: '' } } } }), false, 'an empty string is not a value');
    assert.strictEqual(rule({ captcha: { providers: { recaptcha: { siteKey: null } } } }), false);
  });

  test('holds(path): only what the config itself holds counts, never an inherited property', () => {
    assert.strictEqual(holds('features.constructor')({ features: { blog: true } }), false);
    assert.strictEqual(chosen('features.toString')({ features: {} }), false);
  });

  test('holds(path): an object at the path holds, even an empty one, and false does not', () => {
    const rule = holds('certificates.providers.apple');

    assert.strictEqual(rule({ certificates: { providers: { apple: { bundleIdPrefix: 'com.acme' } } } }), true);
    assert.strictEqual(rule({ certificates: { providers: { apple: {} } } }), true, 'an empty settings block is still a declared block');
    assert.strictEqual(rule({ certificates: { providers: { apple: false } } }), false, 'the block dropped');
  });

  test('ships(platform, format): a desktop target ships the format unless the platform or the format is false', () => {
    const rule = ships('linux', 'snap');

    assert.strictEqual(rule(DESKTOP), true, 'no platforms block: the default formats ship');
    assert.strictEqual(rule({ ...DESKTOP, platforms: { linux: { formats: { snap: { channels: ['stable'] } } } } }), true, 'declared');
    assert.strictEqual(rule({ ...DESKTOP, platforms: { linux: {} } }), true, 'the platform declared, the format left alone');
    assert.strictEqual(rule({ ...DESKTOP, platforms: { linux: { formats: { snap: false } } } }), false, 'the format turned off');
    assert.strictEqual(rule({ ...DESKTOP, platforms: { linux: false } }), false, 'the platform turned off');
    assert.strictEqual(rule({ ...DESKTOP, platforms: { windows: false } }), true, 'another platform off leaves this one on');
    // Only a desktop brand ships a desktop format
    assert.strictEqual(rule({}), false);
    assert.strictEqual(rule({ targets: { web: { type: 'web' }, extension: { type: 'extension' } } }), false);
    assert.strictEqual(rule({ platforms: { linux: { formats: { snap: {} } } } }), false, 'a declaration with no desktop target');

    assert.strictEqual(rule.path, 'platforms.linux.formats.snap');
    assert.strictEqual(ships('windows', 'nsis').path, 'platforms.windows.formats.nsis');
  });

  test('signsWith(strategy): the desktop target ships the Windows installer and signs it with that strategy, the default included', () => {
    const selfHosted = signsWith('self-hosted');
    const cloud = signsWith('cloud');
    const strategy = (name) => ({ ...DESKTOP, platforms: { windows: { signing: { strategy: name, ...(name === 'cloud' ? { cloud: { provider: 'azure' } } : {}) } } } });

    assert.strictEqual(selfHosted(DESKTOP), true, 'no strategy written: self-hosted is the default');
    assert.strictEqual(selfHosted(strategy('self-hosted')), true);
    assert.strictEqual(selfHosted(strategy('cloud')), false);
    assert.strictEqual(cloud(strategy('cloud')), true);
    assert.strictEqual(cloud(DESKTOP), false, 'the default is not the cloud');

    assert.strictEqual(selfHosted({ ...DESKTOP, platforms: { windows: false } }), false, 'Windows turned off');
    assert.strictEqual(selfHosted({ ...DESKTOP, platforms: { windows: { formats: { nsis: false } } } }), false, 'the installer turned off');
    assert.strictEqual(selfHosted({ ...DESKTOP, platforms: { linux: false } }), true, 'another platform off leaves Windows on');
    assert.strictEqual(selfHosted({}), false, 'no desktop target');
    assert.strictEqual(selfHosted({ platforms: { windows: { signing: { strategy: 'self-hosted' } } } }), false, 'a strategy with no desktop target');
  });

  test('signsWith(strategy, provider): the cloud strategy also has to name that provider', () => {
    const azure = signsWith('cloud', 'azure');
    const cloud = (provider) => ({ windows: { signing: { strategy: 'cloud', cloud: { provider } } } });

    assert.strictEqual(azure({ ...DESKTOP, platforms: cloud('azure') }), true);
    assert.strictEqual(azure({ ...DESKTOP, platforms: cloud('sslcom') }), false, 'another provider');
    assert.strictEqual(azure({ ...DESKTOP, platforms: { windows: { signing: { cloud: { provider: 'azure' } } } } }), false, 'the provider written, the strategy left at its default');
    assert.strictEqual(azure({ ...DESKTOP, platforms: { windows: { ...cloud('azure').windows, formats: { nsis: false } } } }), false, 'the installer turned off');
    assert.strictEqual(azure({ platforms: cloud('azure') }), false, 'no desktop target');
  });

  test('onUnlessOff(path): absent means on, and only a literal false turns it off', () => {
    const rule = onUnlessOff('captcha.providers.recaptcha.enabled');

    assert.strictEqual(rule({}), true, 'a config that says nothing has the feature on');
    assert.strictEqual(rule({ captcha: { providers: { recaptcha: { enabled: true } } } }), true);
    assert.strictEqual(rule({ captcha: { providers: { recaptcha: { enabled: false } } } }), false);
  });

  test('onUnlessOff(path): only a false the config itself holds turns it off, never an inherited one', () => {
    const recaptcha = Object.create({ enabled: false });

    assert.strictEqual(onUnlessOff('captcha.providers.recaptcha.enabled')({ captcha: { providers: { recaptcha } } }), true);
  });

  test('onlyWhenOn(path): absent means off, and only a literal true turns it on', () => {
    const rule = onlyWhenOn('directory.enabled');

    assert.strictEqual(rule.path, 'directory.enabled');
    assert.strictEqual(rule({ directory: { enabled: true } }), true);
    for (const directory of [undefined, null, false, {}, { enabled: false }, { enabled: null }, { enabled: 'true' }]) {
      assert.strictEqual(rule({ directory }), false, JSON.stringify(directory));
    }
  });

  test('marketingOn(key): each list is on until a brand turns it off, what omega sends by itself and the clean-up are off until one turns them on', () => {
    // A section as a brand may write it, and whether a list and a switch that is off by default read on
    for (const [section, list, consequential] of [
      [undefined, true, false],
      [{}, true, false],
      [{ enabled: true }, true, true],
      [{ enabled: false }, false, false],
      [{ enabled: null }, true, false],
      [{ enabled: 'true' }, true, false],
      [null, true, false],
      [false, false, false],
    ]) {
      for (const [key, on] of [['campaigns', list], ['newsletter', list], ['prune', consequential], ['campaigns.recurring', consequential], ['newsletter.recurring', consequential]]) {
        const config = {};
        setAtPath(config, `marketing.${key}`, section);

        assert.strictEqual(marketingOn(key)(config), on, `${key}: ${JSON.stringify(section)}`);
      }
    }

    for (const key of ['prune', 'campaigns.recurring', 'newsletter.recurring']) {
      const rule = marketingOn(key);

      assert.strictEqual(rule.path, `marketing.${key}.enabled`);
      for (const above of [null, false, 'true', true]) {
        assert.strictEqual(rule({ marketing: above }), false, `${key}: ${JSON.stringify(above)} for the whole of marketing`);
        assert.strictEqual(rule({ marketing: { [key.split('.')[0]]: above } }), false, `${key}: ${JSON.stringify(above)} for its section`);
      }
    }

    assert.strictEqual(marketingOn('prune')({ marketing: { campaigns: { enabled: false }, prune: { enabled: true } } }), true, 'another key off leaves this one on');
  });

  // Each email role's section as a brand may write it, and the line that turns the role off, none while it is on
  const roleShapes = (role, id) => [
    [undefined, null],
    [{ providers: { [id]: {} } }, null],
    [{ enabled: null, providers: { [id]: {} } }, null],
    [{ enabled: false, providers: { [id]: {} } }, `marketing.${role}.enabled: false`],
    [null, `marketing.${role}: null`],
    [{ enabled: true }, null],
    [{ enabled: true, providers: {} }, null],
    [{ enabled: true, providers: { [id]: { ownId: 'one-of-the-brand' } } }, null],
    [false, `marketing.${role}: false`],
    [{ enabled: true, providers: false }, `marketing.${role}.providers: false`],
    [{ enabled: true, providers: null }, `marketing.${role}.providers: null`],
    [{ enabled: true, providers: { [id]: false } }, `marketing.${role}.providers.${id}: false`],
    [{ enabled: true, providers: { [id]: null } }, `marketing.${role}.providers.${id}: null`],
    [{ enabled: true, providers: { another: {} } }, `marketing.${role}.providers does not pick ${id}`],
  ];

  for (const [role, id] of [['newsletter', 'beehiiv'], ['campaigns', 'sendgrid']]) {
    test(`emailRoleOn('${role}'): on while its switch is on and ${id} is picked, and offLine says which line turns it off`, () => {
      const rule = emailRoleOn(role);

      for (const [section, line] of roleShapes(role, id)) {
        const config = { marketing: { [role]: section } };

        assert.strictEqual(rule(config), line === null, JSON.stringify(section));
        if (line) assert.strictEqual(rule.offLine(config), line);
      }
    });
  }

  test('omega manage asks for the Beehiiv key exactly while that list is on', () => {
    for (const [section, line] of roleShapes('newsletter', 'beehiiv')) {
      const config = { cloud: { config: { projectId: 'acme-live' } }, targets: { backend: { type: 'backend' } }, marketing: { newsletter: section } };
      const asked = missingEnvKeys(config, {}, { verb: 'manage' }).some(({ key, service }) => key === 'BEEHIIV_API_KEY' && service === 'newsletter');

      assert.strictEqual(asked, line === null, JSON.stringify(section));
    }
  });

  test('chosen(path, name): holds only when the path names that provider', () => {
    const rule = chosen('platforms.windows.signing.cloud.provider', 'azure');
    const provider = (name) => ({ platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: name } } } } });

    assert.strictEqual(rule(provider('azure')), true);
    assert.strictEqual(rule(provider('sslcom')), false, 'another provider owes nothing of this one');
    assert.strictEqual(rule({}), false);
  });

  test('hasTarget(...types): holds when the brand has a target of one of those types', () => {
    const backend = hasTarget('backend');

    assert.strictEqual(backend({ targets: { web: { type: 'web' }, backend: { type: 'backend' } } }), true);
    assert.strictEqual(backend({ targets: { web: { type: 'web' } } }), false);
    assert.strictEqual(backend({}), false, 'no targets, no backend');
    // The type decides, never the target's name
    assert.strictEqual(backend({ targets: { api: { type: 'backend' } } }), true);
    assert.strictEqual(hasTarget('web')({ targets: { site: { type: 'web' } } }), true);

    const signing = hasTarget('desktop', 'mobile');
    assert.strictEqual(signing({ targets: { desktop: { type: 'desktop' } } }), true);
    assert.strictEqual(signing({ targets: { mobile: { type: 'mobile' } } }), true);
    assert.strictEqual(signing({ targets: { web: { type: 'web' }, extension: { type: 'extension' } } }), false);
  });

  test('sendsPush(sender, environment): holds when that sender sends to an app there, the default sender counted', () => {
    const config = (app, targets = { backend: { type: 'backend' }, ...DESKTOP.targets }) => ({
      targets,
      certificates: { providers: { apple: { apps: [{ bundleId: 'com.acme.phone', push: ['sandbox'], ...app }] } } },
    });
    const rule = sendsPush('backend', 'sandbox');

    assert.strictEqual(rule(config({ pushFrom: ['backend'] })), true);
    assert.strictEqual(rule(config({})), true, 'nobody named, and the brand has a backend');
    assert.strictEqual(rule(config({}, DESKTOP.targets)), false, 'nobody named, and it has none');
    assert.strictEqual(rule(config({ pushFrom: ['desktop'] })), false, 'another sender');
    assert.strictEqual(rule(config({ push: ['production'] })), false, 'another environment');
    assert.strictEqual(rule({}), false);

    assert.strictEqual(sendsPush('desktop', 'sandbox')(config({ pushFrom: ['desktop'] })), true);
    // What a refused deploy names as the line that asks for the key
    assert.strictEqual(rule.path, 'certificates.providers.apple.apps');
  });

  test('realProject(): only a demo-* id fails it, and an id not yet chosen still holds', () => {
    const rule = realProject();
    const project = (projectId) => ({ cloud: { provider: 'firebase', config: { projectId } } });

    assert.strictEqual(rule(project('acme-live')), true);
    assert.strictEqual(rule(project('demo-acme')), false, 'a demo-* project is local only');
    // The cloud service's selection flow is how a brand gets a project, so it still runs
    assert.strictEqual(rule({}), true, 'no project id yet is not a demo project');
    assert.strictEqual(rule(project('')), true, 'an empty id is one not yet chosen');
  });

  test('all(...rules): holds only when every rule holds', () => {
    const rule = all(holds('captcha.providers.recaptcha.siteKey'), hasTarget('backend'));
    const siteKey = { captcha: { providers: { recaptcha: { siteKey: '6Lc-abc' } } } };

    assert.strictEqual(rule({ ...siteKey, targets: { backend: { type: 'backend' } } }), true);
    assert.strictEqual(rule({ ...siteKey, targets: { web: { type: 'web' } } }), false);
    assert.strictEqual(rule({ targets: { backend: { type: 'backend' } } }), false);
  });

  test('any(...rules): holds when one rule holds', () => {
    const rule = any(hasTarget('desktop'), realProject());

    assert.strictEqual(rule({ targets: { desktop: { type: 'desktop' } } }), true);
    assert.strictEqual(rule({ cloud: { config: { projectId: 'acme-live' } }, targets: { web: { type: 'web' } } }), true);
    assert.strictEqual(rule({ cloud: { config: { projectId: 'demo-acme' } }, targets: { web: { type: 'web' } } }), false);
    assert.strictEqual(rule({ cloud: { config: { projectId: 'demo-acme' } }, targets: { desktop: { type: 'desktop' } } }), true);
  });
});
