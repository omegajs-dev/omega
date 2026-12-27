/**
 * Analytics service: one GA4 stream per enabled target, the GA property ↔
 * Firebase project link, and the Meta and TikTok pixels.
 *
 * The two halves gate apart. Without a propertyId or Google credentials the
 * google operations are filtered out and the pixels still run; a missing pixel
 * token warns with guidance and never fails. `analytics.providers.{provider}:
 * false` disables a provider and stops every ask (docs/manager/analytics.md).
 */
const { envKeysByGroup } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { serviceInputSpec } = require('../../config.js');
const { googleTokenStorePath } = require('../../lib/google-auth.js');
const chalk = require('chalk').default;
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { GoogleAnalyticsAPI } = require('./lib/analytics-api.js');
const { MetaMarketingAPI } = require('./lib/meta-api.js');
const { TikTokBusinessAPI } = require('./lib/tiktok-api.js');
const { resolveGoogleProperty } = require('./lib/property-flow.js');
const { hasPixelWork } = require('./lib/pixel-provision.js');
const { META_PIXEL, TIKTOK_PIXEL } = require('./lib/pixel-specs.js');

// Operations that need the GA Admin API (and therefore propertyId + creds)
const GOOGLE_OPERATIONS = new Set(['google-streams', 'google-firebase-link']);

// The client the Google sign-in goes through: its id and its secret
const GOOGLE_KEYS = envKeysByGroup()['google-oauth'];

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.analytics,
  setup: async (context) => {
    const analytics = context.brandConfig.analytics || {};

    const domain = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domain) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    // The GOOGLE half only, once the brand wants GA4 (a propertyId, the same
    // rule the key's askedWhen states); each pixel operation asks for its own
    // token in place (lib/pixel-token.js), so a pixel-only brand is never asked
    // for a Google credential it has no use for.
    if (!context.analyticsApi && analytics.providers?.google?.propertyId) {
      await requestServiceInput(context, serviceInputSpec('analytics', {
        names: GOOGLE_KEYS,
        label: 'Google Analytics',
      }));
    }

    const { env = process.env } = context.options || {};
    const haveGoogleAuth = Boolean(context.analyticsApi) || GOOGLE_KEYS.every((key) => env[key]);

    // Missing property + creds available → offer the interactive account +
    // property selection/creation flow (lands both ids in omega.json5, and
    // in the in-memory config re-read just below)
    if (!analytics.providers?.google?.propertyId && haveGoogleAuth) {
      const flowApi = context.analyticsApi || new GoogleAnalyticsAPI({
        tokenStorePath: googleTokenStorePath(context),
        brandRoot: context.brandRoot,
        companyRoot: context.companyRoot,
        env,
      });
      await resolveGoogleProperty(context, flowApi);
    }

    const providers = context.brandConfig.analytics?.providers || {};
    const google = providers.google || {};
    const meta = providers.meta || {};
    const tiktok = providers.tiktok || {};

    // A pixel half has work when its id is configured (token check), an
    // account id names where to create it, or — Meta — a token in hand (or an
    // interactive run that can ask for one) can discover the account itself
    const metaWork = hasPixelWork(context.brandConfig, META_PIXEL, context.options);
    const tiktokWork = hasPixelWork(context.brandConfig, TIKTOK_PIXEL, context.options);
    const havePixelWork = metaWork || tiktokWork;

    if (!google.propertyId && !havePixelWork) {
      return { skip: true, reason: 'no analytics providers configured (analytics.providers.google.propertyId / meta.{id,accountId} / tiktok.{id,accountId})' };
    }

    // Decide whether the google operations can run this pass
    let operations = context.operations;
    if (!google.propertyId) {
      console.log(chalk.dim('    ⊘ google operations skipped: no analytics.providers.google.propertyId'));
      operations = operations.filter((op) => !GOOGLE_OPERATIONS.has(op.name));
    } else if (!haveGoogleAuth) {
      if (!havePixelWork) {
        return { skip: true, reason: `no ${GOOGLE_KEYS.join('/')} configured (set them in the .env of the brand or its company)` };
      }
      console.log(chalk.dim(`    ⊘ google operations skipped: no ${GOOGLE_KEYS.join('/')} in the .env of the brand or its company`));
      operations = operations.filter((op) => !GOOGLE_OPERATIONS.has(op.name));
    }

    const needsGoogleApi = operations.some((op) => GOOGLE_OPERATIONS.has(op.name));

    // A pixel client is built only for a provisioning pass — a brand whose
    // pixel id is already config never touches the platform's API
    const needsPixelApi = (work, provider) => Boolean(work && !provider.id);

    // Tests inject fake clients via context.analyticsApi/metaApi/tiktokApi
    return {
      analyticsApi: needsGoogleApi
        ? (context.analyticsApi || new GoogleAnalyticsAPI({
          tokenStorePath: googleTokenStorePath(context),
          brandRoot: context.brandRoot,
          companyRoot: context.companyRoot,
          env,
        }))
        : null,
      metaApi: context.metaApi || (needsPixelApi(metaWork, meta) ? new MetaMarketingAPI({ env }) : null),
      tiktokApi: context.tiktokApi || (needsPixelApi(tiktokWork, tiktok) ? new TikTokBusinessAPI({ env }) : null),
      domain,
      propertyId: google.propertyId || null,
      accountId: google.accountId || null,
      operations,
    };
  },
});
