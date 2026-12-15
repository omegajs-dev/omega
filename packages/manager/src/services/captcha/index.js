/**
 * Captcha service (`captcha.providers.recaptcha`): validates the brand's OWN
 * classic reCAPTCHA keys, never a company-shared key.
 *
 * Classic reCAPTCHA has no key-management API, so this proves what it can (the
 * secret) and prints the console link for the domain list.
 *
 * The SITE key is config, public because every page with a form renders it; the
 * SECRET is RECAPTCHA_SECRET_KEY in the brand .env. A missing half is asked for,
 * or skipped with guidance (docs/manager/captcha.md).
 */
const chalk = require('chalk').default;
const { defaultAddressReason } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { resolveConfigValue } = require('../../lib/config-flow.js');
const { RecaptchaAPI } = require('./lib/recaptcha-api.js');
const { recaptchaConsoleUrl } = require('./lib/console-url.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.captcha,
  setup: async (context) => {
    // Read before the site-key ask: a brand with no domain has no key to register
    const url = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '');
    if (!url) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(url);
    if (pagesReason) return { skip: true, reason: pagesReason };

    // The site key's ONE home is config (#893), so a missing one is ASKED for
    // right here through the config flow, which lands it in omega.json5 and
    // patches the in-memory config so the rest of this run sees it. A run that
    // cannot prompt gets null back and falls through to the warning below.
    const configuredSiteKey = await resolveConfigValue(context, {
      path: 'captcha.providers.recaptcha.siteKey',
      label: 'reCAPTCHA site key',
      disablePath: SERVICE_SWITCHES.captcha.path,
      instructions: [
        "Create a CLASSIC reCAPTCHA key in the brand's OWN GCP project (never a shared company key),",
        'then paste the SITE key here. The secret half stays in the brand .env.',
      ],
      entry: {
        url: recaptchaConsoleUrl(context.brandConfig, null),
        message: 'reCAPTCHA site key (the public half):',
      },
    });

    // The ORPHAN SECRET: the backend enforces verification the moment the secret
    // exists, so with no site key every protected POST is a silent 403. This is
    // the ONE place that sees both halves; the reverse direction is the env
    // schema's `requiredWhen` rule. Neither half is fine, and skips below.
    const { env = process.env } = context.options || {};
    const configuredSecret = env.RECAPTCHA_SECRET_KEY || null;
    if (configuredSecret && !configuredSiteKey) {
      console.log(`      ${chalk.yellow('⚠')} RECAPTCHA_SECRET_KEY is set but captcha.providers.recaptcha.siteKey is missing from config — the client sends an empty token and every protected POST 403s. Paste the site key into config/omega.json5: ${recaptchaConsoleUrl(context.brandConfig, configuredSiteKey)}`);
    }

    // De-ITW: the ask points at the GCP reCAPTCHA console (the brand's OWN
    // project) via the registry entries — the paste flow is the ONLY path to
    // a key; no default value exists anywhere. The registry carries the SECRET
    // half only: the public site key is config, asked for above (#893).
    const gate = await requestServiceInput(context, serviceInputSpec('captcha'));
    if (gate) return gate;
    const siteKey = configuredSiteKey;

    // Tests inject a fake client via context.recaptchaApi
    return {
      recaptchaApi: context.recaptchaApi || new RecaptchaAPI({ env }),
      siteKey,
      domain: url,
    };
  },
});
