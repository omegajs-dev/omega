/**
 * The page half of every suite that reads what the ad and analytics providers
 * were told: their globals (`gtag`, `fbq`, `ttq`) as recorders, since each real
 * one is a cloud service's own script. A provider left out is what an ad
 * blocker leaves: no global at all.
 */

// Every call in order, as `[provider, ...args]`; TikTok's carries its method first.
export const told = [];

const RECORDERS = {
  gtag: (...args) => { told.push(['gtag', ...args]); },
  fbq: (...args) => { told.push(['fbq', ...args]); },
  ttq: Object.fromEntries(['track', 'identify', 'page'].map((method) => [method, (...args) => { told.push(['ttq', method, ...args]); }])),
};

/**
 * Put the named recorders on the page.
 * @param {string[]} [providers] - Every one by default.
 */
export function install(providers = Object.keys(RECORDERS)) {
  providers.forEach((name) => { window[name] = RECORDERS[name]; });
}
