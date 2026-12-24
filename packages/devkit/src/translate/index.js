/**
 * @omega.js/devkit/translate — the shared OMEGA translation system: language
 * SSOT, provider abstraction (claude via local Claude Code / chatgpt via
 * OpenAI), the batch translation engine, and the committed per-string cache.
 * Config contract (shared `translation` section of omega.json5):
 *   { enabled, default, languages, providers: { claude|chatgpt: {} }, model }
 */
const { chosenProvider } = require('@omega.js/config');
const { onUnlessOff } = require('@omega.js/config/env-when');
const { LANGUAGE_NAMES, LANGUAGE_LOCALES, RTL_LANGUAGES, isRTL, languageName, ogLocale, assertKnownLanguages } = require('./languages.js');
const { PROVIDERS, DEFAULT_MODELS, resolveProvider } = require('./providers.js');
const { translateStrings, preserveWhitespace, CONTROL, BATCH_SIZE, CONCURRENCY } = require('./engine.js');
const { hashKey, cachePath, loadCache, saveCache } = require('./cache.js');
const { translateCached, isCachedOnly } = require('./cached.js');

const translationOn = onUnlessOff('translation.enabled');

// What a run says when the settings answer `enabled: false`
const TRANSLATION_OFF = 'Translation is off: set translation.languages in config/omega.json5, and turn off neither the section nor its engine (translation.providers).';

/**
 * Read + validate the `translation` section of a resolved config.
 * @param {object} config - resolved omega.json5 config
 * @returns {{ enabled: boolean, default: string, languages: string[], provider: string|null, model: string|null }}
 *   enabled is false when the section is off, lists no languages, or turns every
 *   provider off, which leaves provider null
 */
function resolveTranslationSettings(config) {
  const section = config?.translation || {};
  const languages = section.languages || [];

  assertKnownLanguages(languages);

  // The engine is a KEY under translation.providers, and claude, which needs no API key,
  // is the default
  const provider = chosenProvider(section.providers, 'claude');

  return {
    enabled: translationOn(config) && languages.length > 0 && provider !== null,
    default: section.default || 'en',
    languages,
    provider,
    model: section.model || null,
  };
}

module.exports = {
  // languages
  LANGUAGE_NAMES, LANGUAGE_LOCALES, RTL_LANGUAGES, isRTL, languageName, ogLocale, assertKnownLanguages,
  // providers
  PROVIDERS, DEFAULT_MODELS, resolveProvider,
  // engine
  translateStrings, preserveWhitespace, CONTROL, BATCH_SIZE, CONCURRENCY,
  // cache
  hashKey, cachePath, loadCache, saveCache,
  // the one cached call
  translateCached, isCachedOnly,
  // config
  resolveTranslationSettings, TRANSLATION_OFF,
};
