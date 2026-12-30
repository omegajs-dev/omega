// `npx omega cdp theme <dark|light|system>` — flip the app's theme live
// (omega.theme via the main window's renderer).
//
// Flips every renderer (BrowserWindows AND WebContentsViews) with no restart —
// nativeTheme.themeSource → prefers-color-scheme → the preload applier
// rewrites <html data-bs-theme>. The choice PERSISTS in storage (wins over
// config.theme.appearance on later boots) — flip back when you're done.

const { APPEARANCES } = require('@omega.js/client/modules/appearance.js');
const client = require('./client');

module.exports = async function (options) {
  const source = options._[2];
  if (!APPEARANCES.includes(source)) {
    throw new Error(`Usage: npx omega cdp theme <${APPEARANCES.join('|')}>`);
  }

  const state = await client.evaluate(client.MAIN_VIEW, `window.desktop.theme.set('${source}')`, { env: options.env });
  console.log(`theme: source=${state.source} resolved=${state.resolved}`);
};
