/**
 * Advertising service: proves the brand's domain is in the configured AdSense
 * account and reports its approval state.
 *
 * The Management API v2 is read-only, so it never mutates AdSense: the manual
 * half is a console link, and a terminal run polls until the site appears.
 * `client` (ca-pub-…) is the API accountId with a `ca-` prefix
 * (docs/manager/advertising.md).
 */
const { defaultAddressReason } = require('@omega.js/config');
const { REQUIRES, serviceInputSpec } = require('../../config.js');
const { googleTokenStorePath } = require('../../lib/google-auth.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { GoogleAdsenseAPI } = require('./lib/adsense-api.js');
const { resolveConfigValue } = require('../../lib/config-flow.js');

const CREATE_ACCOUNT_URL = 'https://adsense.google.com/start/';

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  setup: async (context) => {
    // No provider entry = deliberate absence — never resolve or write back an
    // account the brand didn't opt into (authoring
    // `advertising: { providers: { adsense: {} } }` opts in).
    const provider = context.brandConfig.advertising?.providers?.adsense;
    if (!provider) {
      return { skip: true, reason: 'no advertising.providers.adsense section in omega.json5 (author it, even empty, to opt in)' };
    }

    const domain = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domain) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(domain);
    if (pagesReason) return { skip: true, reason: pagesReason };

    // The shared setup contract: ask for the Google OAuth client right
    // here — provide, skip this run, or disable AdSense for good.
    let gate = null;
    if (!context.adsenseApi) {
      gate = await requestServiceInput(context, serviceInputSpec('advertising'));
    }
    const { env = process.env } = context.options || {};
    const haveCreds = Boolean(
      context.adsenseApi
      || (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    );

    // Tests inject a fake client via context.adsenseApi
    const makeApi = () => context.adsenseApi || new GoogleAdsenseAPI({
      tokenStorePath: googleTokenStorePath(context),
      brandRoot: context.brandRoot,
      companyRoot: context.companyRoot,
      env,
    });

    // Missing client id → offer the interactive selection flow (lands in
    // omega.json5); needs credentials. The Management API wants the bare
    // pub-… account id — `client` carries the embed-ready ca-pub-… form.
    let client = provider.client;
    if (!client && haveCreds) {
      const flowApi = makeApi();
      client = await resolveConfigValue(context, {
        path: 'advertising.providers.adsense.client',
        // The provider opt-out, never `client: false`: a falsy provider entry
        // is the deliberate-absence skip above.
        disablePath: REQUIRES.advertising.disablePath,
        label: 'AdSense account',
        choices: () => flowApi.listAccounts(),
        getName: (account) => {
          const id = account.name.replace('accounts/', '');
          return `${account.displayName || id} (${id})`;
        },
        getValue: (account) => `ca-${account.name.replace('accounts/', '')}`,
        createNew: { label: 'account', url: CREATE_ACCOUNT_URL, refreshChoices: true },
      });
    }
    if (!client) {
      return { skip: true, reason: 'no advertising.providers.adsense.client configured (ca-pub-… from https://adsense.google.com → Settings → Account information, or rerun interactively)' };
    }
    const accountId = client.replace(/^ca-/, '');

    if (!haveCreds) {
      return gate || { skip: true, reason: 'no GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET configured (set them in the .env of the brand or its company)' };
    }

    return {
      adsenseApi: makeApi(),
      accountId,
      domain,
    };
  },
});
