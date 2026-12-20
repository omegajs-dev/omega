/**
 * The converters the retired-key rows of `omega migrate` share: each turns an
 * old value into the writes that replace it, or refuses it with a reason the
 * pass prints. A row's `convert(value, at)` answers `[{ path, value, from? }]`.
 */
const { isPlainObject } = require('@omega.js/config/merge');

/**
 * Thrown by a row's `convert` for a value it must not move: the pass reports a
 * refusal line with its message at `path` (the finding's own, by default) and
 * leaves everything inside `holds` (the finding, by default) as written.
 */
class ConvertRefused extends Error {
  constructor(message, { path, holds } = {}) {
    super(message);
    Object.assign(this, { path, holds });
  }
}

/**
 * A one-value converter as a row's `convert`: its one write, at the finding's
 * destination, replacing the finding.
 * @param {Function} convert - Old value to new value.
 * @returns {(value: *, at: { path: string, to: string }) => Array<{ path: string, value: *, from: string[] }>}
 */
function oneWrite(convert) {
  return (value, { path, to }) => [{ path: to, value: convert(value), from: [path] }];
}

/**
 * The converter of a setting that lands at its new key as it is.
 * @param {*} value
 * @returns {*} The value itself.
 */
function unchanged(value) {
  return value;
}

/**
 * The old repo block's owner: its `org`. Presence is the switch now, so a
 * block that said `enabled: false` is refused, and so is one with no org.
 * @param {*} block - The authored `repo.providers.github`.
 * @returns {string}
 */
function repoOwner(block) {
  if (isPlainObject(block) && block.enabled === false) {
    throw new ConvertRefused("the block says enabled: false, and the repo block's presence is the switch now: delete the whole repo block by hand to keep the repo service off");
  }
  if (!isPlainObject(block) || typeof block.org !== 'string' || !block.org) {
    throw new ConvertRefused('no org to move: write repo.owner by hand');
  }

  return block.org;
}

/**
 * An seo item's `author.token` as the variable NAME it pointed at: `env:X`
 * becomes `X`; a bare `env:` names nothing, and anything else is a literal
 * token, which never moves into config: both are refused.
 * @param {*} value - The authored `author.token`.
 * @returns {string}
 */
function tokenEnvName(value) {
  if (value === 'env:') throw new ConvertRefused('the value names no variable; write author.tokenEnv: "<NAME>" by hand');
  if (typeof value === 'string' && value.startsWith('env:')) return value.slice('env:'.length);

  throw new ConvertRefused('a token never lives in config; put it in .env as a variable and write author.tokenEnv: "<NAME>"');
}

/**
 * The old `platforms.linux.snap` as its format: presence is the switch, so an
 * off snap (`false`, or `enabled: false`) is `false`, an on one keeps its own
 * settings without `enabled`, and `true` is `{}`. Anything else is refused.
 * @param {*} value - The authored `platforms.linux.snap`.
 * @returns {object|false}
 */
function snapFormat(value) {
  if (value === true) return {};
  if (value === false) return false;
  if (!isPlainObject(value)) {
    throw new ConvertRefused('platforms.linux.snap is neither an object nor a boolean; write platforms.linux.formats.snap by hand');
  }

  const { enabled, ...settings } = value;
  return enabled === false ? false : settings;
}

module.exports = { ConvertRefused, oneWrite, unchanged, repoOwner, tokenEnvName, snapFormat };
