/** The page half of analytics/consent/banner: what a visitor has on screen, and what was stored and counted. */
import omega from '@omega.js/web/runtime';
import { told } from './pixels.js';

const named = (provider) => told.filter(([name]) => name === provider).map(([, , event]) => event);

/** The page right now. `panel` is the open banner's options panel, `switches` each of its checkboxes. */
export function look() {
  const banner = document.querySelector('body > .omega-consent');
  const boxes = banner ? [...banner.querySelectorAll('input')] : [];

  return {
    banner: Boolean(banner),
    tab: Boolean(document.querySelector('body > .omega-consent__tab')),
    panel: banner ? !banner.querySelector('.omega-consent__options').hidden : null,
    switches: Object.fromEntries(boxes.map((box) => [box.id.replace('omega-consent-', ''), box.checked])),
    stored: omega.storage.get('trackingConsent', null),
    // What each provider counted, by the name it was told: GA4 rides `analytics`
    // and Meta `marketing`, so a half-granted panel is told apart.
    events: named('gtag'),
    metaEvents: named('fbq'),
  };
}
