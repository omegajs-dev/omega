/**
 * The two pixel providers, declared once. `discoverAccounts` marks a provider
 * whose client can enumerate the accounts its token sees; any other needs a
 * configured accountId. `acquire` names the flow of a token that is MINTED
 * rather than pasted.
 *
 * WHERE a human gets the token is NOT here: its label, mint URL, hint and
 * permissions are the env schema's, in @omega.js/config.
 */
const chalk = require('chalk').default;
const { permissionNames } = require('@omega.js/config');

const { acquireTikTokToken } = require('./tiktok-auth.js');

const META_PIXEL = {
  key: 'meta',
  label: 'Meta Pixel',
  idLabel: 'Meta Pixel ID',
  envVar: 'META_ACCESS_TOKEN',
  apiKey: 'metaApi',
  accountLabel: 'ad account',
  discoverAccounts: true,
  accountGuidance: 'Assign an ad account to the system user in Business Settings → Users → System users → Add assets',
  instructions: [
    `1. Mint a Business Manager SYSTEM USER token with ${chalk.cyan(permissionNames('META_ACCESS_TOKEN').join(', '))} (the next step opens the page)`,
    '2. The ad account that token can see is selected for you, and the pixel is created on it',
    `3. The same token signs the Conversions API events ${chalk.cyan('@omega.js/backend')} sends`,
  ],
};

// SCAFFOLD: no discoverAccounts until TikTok's app is provisioned and
// the shapes are proven, so the advertiser id stays required config, and the
// create path waits for a configured accountId. The token, though, is not
// a standing key: `acquire` mints it through the portal exchange.
const TIKTOK_PIXEL = {
  key: 'tiktok',
  label: 'TikTok Pixel',
  idLabel: 'TikTok Pixel Code',
  envVar: 'TIKTOK_ACCESS_TOKEN',
  apiKey: 'tiktokApi',
  accountLabel: 'advertiser',
  acquire: acquireTikTokToken,
  instructions: [
    `1. Paste the developer app's id when asked: it is saved at ${chalk.cyan('analytics.providers.tiktok.appId')}`,
    '2. Paste its app secret once: it authorizes the portal and is never saved',
    `3. The exchange runs here and saves only ${chalk.cyan('TIKTOK_ACCESS_TOKEN')}`,
  ],
};

module.exports = { META_PIXEL, TIKTOK_PIXEL };
