/**
 * Unit tests for @omega.js/config's named env rules: the small set every
 * `requiredWhen` and `askedWhen` in the env schema is written with. A rule is
 * a function of the brand's config that answers true or false; each one here
 * meets a config that makes it hold and one that does not.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { holds, onUnlessOff, chosen, hasTarget, realProject, ships, signsWith, all, any } = require('../src/env-when.js');

const DESKTOP = { targets: { desktop: { type: 'desktop' } } };

describe('env-when', () => {
  test('holds(path): a value at the path holds, an absent or empty one does not', () => {
    const rule = holds('captcha.providers.recaptcha.siteKey');

    expect(rule({ captcha: { providers: { recaptcha: { siteKey: '6Lc-abc' } } } })).toBe(true);
    expect(rule({})).toBe(false);
    expect(rule({ captcha: { providers: { recaptcha: {} } } })).toBe(false);
    expect(rule({ captcha: { providers: { recaptcha: { siteKey: '' } } } }), 'an empty string is not a value').toBe(false);
    expect(rule({ captcha: { providers: { recaptcha: { siteKey: null } } } })).toBe(false);
  });

  test('holds(path): an object at the path holds, even an empty one, and false does not', () => {
    const rule = holds('certificates.providers.apple');

    expect(rule({ certificates: { providers: { apple: { bundleIdPrefix: 'com.acme' } } } })).toBe(true);
    expect(rule({ certificates: { providers: { apple: {} } } }), 'an empty settings block is still a declared block').toBe(true);
    expect(rule({ certificates: { providers: { apple: false } } }), 'the block dropped').toBe(false);
  });

  test('ships(platform, format): a desktop target ships the format unless the platform or the format is false', () => {
    const rule = ships('linux', 'snap');

    expect(rule(DESKTOP), 'no platforms block: the default formats ship').toBe(true);
    expect(rule({ ...DESKTOP, platforms: { linux: { formats: { snap: { channels: ['stable'] } } } } }), 'declared').toBe(true);
    expect(rule({ ...DESKTOP, platforms: { linux: {} } }), 'the platform declared, the format left alone').toBe(true);
    expect(rule({ ...DESKTOP, platforms: { linux: { formats: { snap: false } } } }), 'the format turned off').toBe(false);
    expect(rule({ ...DESKTOP, platforms: { linux: false } }), 'the platform turned off').toBe(false);
    expect(rule({ ...DESKTOP, platforms: { windows: false } }), 'another platform off leaves this one on').toBe(true);
    // Only a desktop brand ships a desktop format
    expect(rule({})).toBe(false);
    expect(rule({ targets: { web: { type: 'web' }, extension: { type: 'extension' } } })).toBe(false);
    expect(rule({ platforms: { linux: { formats: { snap: {} } } } }), 'a declaration with no desktop target').toBe(false);

    expect(rule.path).toBe('platforms.linux.formats.snap');
    expect(ships('windows', 'nsis').path).toBe('platforms.windows.formats.nsis');
  });

  test('signsWith(strategy): the desktop target ships the Windows installer and signs it with that strategy, the default included', () => {
    const selfHosted = signsWith('self-hosted');
    const cloud = signsWith('cloud');
    const strategy = (name) => ({ ...DESKTOP, platforms: { windows: { signing: { strategy: name, ...(name === 'cloud' ? { cloud: { provider: 'azure' } } : {}) } } } });

    expect(selfHosted(DESKTOP), 'no strategy written: self-hosted is the default').toBe(true);
    expect(selfHosted(strategy('self-hosted'))).toBe(true);
    expect(selfHosted(strategy('cloud'))).toBe(false);
    expect(cloud(strategy('cloud'))).toBe(true);
    expect(cloud(DESKTOP), 'the default is not the cloud').toBe(false);

    expect(selfHosted({ ...DESKTOP, platforms: { windows: false } }), 'Windows turned off').toBe(false);
    expect(selfHosted({ ...DESKTOP, platforms: { windows: { formats: { nsis: false } } } }), 'the installer turned off').toBe(false);
    expect(selfHosted({ ...DESKTOP, platforms: { linux: false } }), 'another platform off leaves Windows on').toBe(true);
    expect(selfHosted({}), 'no desktop target').toBe(false);
    expect(selfHosted({ platforms: { windows: { signing: { strategy: 'self-hosted' } } } }), 'a strategy with no desktop target').toBe(false);
  });

  test('signsWith(strategy, provider): the cloud strategy also has to name that provider', () => {
    const azure = signsWith('cloud', 'azure');
    const cloud = (provider) => ({ windows: { signing: { strategy: 'cloud', cloud: { provider } } } });

    expect(azure({ ...DESKTOP, platforms: cloud('azure') })).toBe(true);
    expect(azure({ ...DESKTOP, platforms: cloud('sslcom') }), 'another provider').toBe(false);
    expect(azure({ ...DESKTOP, platforms: { windows: { signing: { cloud: { provider: 'azure' } } } } }), 'the provider written, the strategy left at its default').toBe(false);
    expect(azure({ ...DESKTOP, platforms: { windows: { ...cloud('azure').windows, formats: { nsis: false } } } }), 'the installer turned off').toBe(false);
    expect(azure({ platforms: cloud('azure') }), 'no desktop target').toBe(false);
  });

  test('onUnlessOff(path): absent means on, and only a literal false turns it off', () => {
    const rule = onUnlessOff('captcha.providers.recaptcha.enabled');

    expect(rule({}), 'a config that says nothing has the feature on').toBe(true);
    expect(rule({ captcha: { providers: { recaptcha: { enabled: true } } } })).toBe(true);
    expect(rule({ captcha: { providers: { recaptcha: { enabled: false } } } })).toBe(false);
  });

  test('chosen(path, name): holds only when the path names that provider', () => {
    const rule = chosen('platforms.windows.signing.cloud.provider', 'azure');
    const provider = (name) => ({ platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: name } } } } });

    expect(rule(provider('azure'))).toBe(true);
    expect(rule(provider('sslcom')), 'another provider owes nothing of this one').toBe(false);
    expect(rule({})).toBe(false);
  });

  test('hasTarget(...types): holds when the brand has a target of one of those types', () => {
    const backend = hasTarget('backend');

    expect(backend({ targets: { web: { type: 'web' }, backend: { type: 'backend' } } })).toBe(true);
    expect(backend({ targets: { web: { type: 'web' } } })).toBe(false);
    expect(backend({}), 'no targets, no backend').toBe(false);
    // The type decides, never the target's name
    expect(backend({ targets: { api: { type: 'backend' } } })).toBe(true);
    expect(hasTarget('web')({ targets: { site: { type: 'web' } } })).toBe(true);

    const signing = hasTarget('desktop', 'mobile');
    expect(signing({ targets: { desktop: { type: 'desktop' } } })).toBe(true);
    expect(signing({ targets: { mobile: { type: 'mobile' } } })).toBe(true);
    expect(signing({ targets: { web: { type: 'web' }, extension: { type: 'extension' } } })).toBe(false);
  });

  test('realProject(): only a demo-* id fails it, and an id not yet chosen still holds', () => {
    const rule = realProject();
    const project = (projectId) => ({ cloud: { provider: 'firebase', config: { projectId } } });

    expect(rule(project('acme-live'))).toBe(true);
    expect(rule(project('demo-acme')), 'a demo-* project is local only').toBe(false);
    // The cloud service's selection flow is how a brand gets a project, so it still runs
    expect(rule({}), 'no project id yet is not a demo project').toBe(true);
    expect(rule(project('')), 'an empty id is one not yet chosen').toBe(true);
  });

  test('all(...rules): holds only when every rule holds', () => {
    const rule = all(holds('captcha.providers.recaptcha.siteKey'), hasTarget('backend'));
    const siteKey = { captcha: { providers: { recaptcha: { siteKey: '6Lc-abc' } } } };

    expect(rule({ ...siteKey, targets: { backend: { type: 'backend' } } })).toBe(true);
    expect(rule({ ...siteKey, targets: { web: { type: 'web' } } })).toBe(false);
    expect(rule({ targets: { backend: { type: 'backend' } } })).toBe(false);
  });

  test('any(...rules): holds when one rule holds', () => {
    const rule = any(hasTarget('desktop'), realProject());

    expect(rule({ targets: { desktop: { type: 'desktop' } } })).toBe(true);
    expect(rule({ cloud: { config: { projectId: 'acme-live' } }, targets: { web: { type: 'web' } } })).toBe(true);
    expect(rule({ cloud: { config: { projectId: 'demo-acme' } }, targets: { web: { type: 'web' } } })).toBe(false);
    expect(rule({ cloud: { config: { projectId: 'demo-acme' } }, targets: { desktop: { type: 'desktop' } } })).toBe(true);
  });
});
