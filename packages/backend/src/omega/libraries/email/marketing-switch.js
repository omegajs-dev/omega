/**
 * The one read of a marketing switch (`marketing.<key>.enabled`: the campaigns
 * and newsletter roles, the monthly prune). Every switch is default-on, so a
 * config assembled outside loadConfig()'s materialization still reads on.
 */

/**
 * Whether a marketing switch is on: on unless `marketing.<key>.enabled` is false.
 * @param {object} config - The brand config.
 * @param {string} key - The switch's section (`campaigns`, `newsletter`, `prune`).
 * @returns {boolean} True when the switch is on.
 */
function marketingSwitchOn(config, key) {
  return config?.marketing?.[key]?.enabled !== false;
}

module.exports = { marketingSwitchOn };
