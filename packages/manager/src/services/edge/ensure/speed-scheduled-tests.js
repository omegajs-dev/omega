/**
 * Ensure a Cloudflare Speed Test schedule for the brand homepage matches
 * `edge.providers.cloudflare.speedTest`.
 *
 * Cloudflare answers a tested page in more than one URL format, so the homepage is found
 * loosely, and one POST makes a schedule or replaces it.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { finishWith } = require('../../../lib/run-gates.js');
const { isNotFound } = require('../lib/cloudflare-api.js');
const { cacheRead } = require('../lib/read-cache.js');
const { getZoneId, hasZone } = require('../lib/ruleset-helper.js');

module.exports = async function ensureSpeedScheduledTests(context) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot, brandConfig, domain } = context;
  const zoneId = getZoneId(context);
  const wanted = brandConfig?.edge?.providers?.cloudflare?.speedTest;

  // === READ ===
  // The Speed API rejects a zone that is not active yet (nameservers pending)
  // with 401 speed.errors.zone_not_active
  let pagesData;
  try {
    pagesData = await api.makeRequest(`/zones/${zoneId}/speed_api/pages`);
  } catch (error) {
    if (error.message.includes('zone_not_active')) {
      if (!wanted) return { status: 'skipped' };

      const reason = `Cloudflare tests the homepage once the zone is active; ${finishWith('edge')}`;
      console.log(`      ${chalk.yellow('⚠')} ${reason}`);
      return { status: 'warned', reason };
    }
    throw error;
  }
  const pages = pagesData.result || [];

  const schedules = [];
  for (const page of pages) {
    try {
      const scheduleData = await api.makeRequest(`/zones/${zoneId}/speed_api/schedule/${encodeURIComponent(page.url)}`);
      if (scheduleData.result) {
        schedules.push({ url: page.url, schedule: scheduleData.result });
      }
    } catch (error) {
      // A page tested by hand has no schedule
      if (!isNotFound(error)) throw error;
    }
  }

  console.log(`      ${chalk.green('✓')} Read`);
  cacheRead(brandRoot, 'speed-scheduled-tests', { schedules });

  // === COMPARE ===
  const homepageUrl = `https://${domain}`;
  const normalizeUrl = (url) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const current = schedules.find((s) => normalizeUrl(s.url) === normalizeUrl(homepageUrl))?.schedule;

  if (!wanted || (current?.frequency === wanted.frequency && current?.region === wanted.region)) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  if (current) {
    console.log(`      ${chalk.dim('·')} ${chalk.cyan(homepageUrl)}: ${chalk.dim(`${current.frequency}/${current.region}`)} => ${chalk.cyan(`${wanted.frequency}/${wanted.region}`)}`);
  }

  // === CHANGE ===
  await change(context, {
    what: `${current ? 'update' : 'create'} the speed test schedule of ${homepageUrl} (${wanted.frequency}, ${wanted.region})`,
    write: () => api.makeRequest(`/zones/${zoneId}/speed_api/schedule/${encodeURIComponent(homepageUrl)}`, {
      method: 'POST',
      body: JSON.stringify({ frequency: wanted.frequency, region: wanted.region }),
    }),
  });
};
