/**
 * Ensure zone settings match `edge.providers.cloudflare.settings`.
 *
 * A setting that is read-only or absent on the zone's plan is left alone, and each one that
 * differs is one change, since Cloudflare has no bulk PATCH.
 */
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { DEFAULTS } = require('../../../config.js');
const { change } = require('../../../lib/change.js');
const { isNotFound } = require('../lib/cloudflare-api.js');
const { cacheRead } = require('../lib/read-cache.js');
const { getZoneId, hasZone } = require('../lib/ruleset-helper.js');

// Settings /zones/{id}/settings leaves out: each needs its own GET
const ADDON_SETTINGS = ['speed_brain', 'fonts'];

// A setting's value on a line: an object stays out of it
const shown = (value) => (typeof value === 'object' && value !== null ? '(object)' : String(value));

module.exports = async function ensureZoneSettings(context) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot, brandConfig } = context;
  const zoneId = getZoneId(context);

  // === READ ===
  const bulkResponse = await api.makeRequest(`/zones/${zoneId}/settings`);
  const settings = {};
  for (const s of bulkResponse.result) {
    settings[s.id] = { value: s.value, editable: s.editable !== false };
  }

  const targetAddons = ADDON_SETTINGS.filter((id) => Object.keys(DEFAULTS.edge.providers.cloudflare.settings).includes(id));
  for (const id of targetAddons) {
    if (settings[id]) continue;
    try {
      const response = await api.makeRequest(`/zones/${zoneId}/settings/${id}`);
      settings[id] = { value: response.result.value, editable: response.result.editable !== false };
    } catch (error) {
      if (!isNotFound(error) && !/undefined zone setting/i.test(error.message)) throw error;
      console.log(`      ${chalk.yellow('⚠')} addon setting ${chalk.bold(id)} not available${chalk.dim(`: ${error.message}`)}`);
    }
  }

  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${Object.keys(settings).length} items)`)}`);
  cacheRead(brandRoot, 'zone-settings', { count: Object.keys(settings).length, settings });

  // === COMPARE ===
  const desired = brandConfig?.edge?.providers?.cloudflare?.settings;
  if (!desired || typeof desired !== 'object') {
    return;
  }

  const updates = {};
  const skipped = [];

  for (const [key, desiredValue] of Object.entries(desired)) {
    const current = settings[key];
    if (!current) continue; // not on this plan
    if (!current.editable) {
      skipped.push(key);
      continue;
    }

    if (isDeepStrictEqual(current.value, desiredValue)) continue;

    updates[key] = desiredValue;
    console.log(`      ${chalk.dim('·')} ${key}: ${chalk.dim(shown(current.value))} => ${chalk.cyan(shown(desiredValue))}`);
  }

  if (skipped.length > 0) {
    console.log(`      ${chalk.yellow('⚠')} ${skipped.length} read-only setting(s) skipped: ${chalk.dim(skipped.join(', '))}`);
  }

  if (Object.keys(updates).length === 0) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  // === CHANGE ===
  for (const [key, value] of Object.entries(updates)) {
    await change(context, {
      what: `set ${key} to ${shown(value)}`,
      write: () => api.makeRequest(`/zones/${zoneId}/settings/${key}`, {
        method: 'PATCH',
        body: JSON.stringify({ value }),
      }),
    });
  }
};
