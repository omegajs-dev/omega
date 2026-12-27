// One usage card of the billing section: a counted feature's numbers as markup.

// Libraries
import { nextReset } from '@omega.js/client/modules/features.js';
import omega from '@omega.js/web/runtime';

/**
 * One feature's card: the month figure as the headline, a bar filled to the
 * share used, and a foot row with the day figure (paced features only) and the
 * moment each counter resets, in the viewer's local time. A limit of -1 is
 * unlimited: no share can be honest about it, so it gets no bar and no resets.
 * @param {object} feature - one of resolveFeatures(), counted and with a limit
 * @returns {string} the markup, every value escaped
 */
export function usageCard(feature) {
  const escape = omega.utilities.escapeHTML;
  const format = (value) => escape(formatMetricValue(feature.id, value));
  const isUnlimited = feature.limit < 0;
  const percent = isUnlimited ? 0 : Math.min(100, Math.round((feature.used / feature.limit) * 100));

  // The catalog's `icon` IS the class string, emitted verbatim.
  const icon = feature.icon
    ? `<i class="${escape(feature.icon)} fa-sm omega-usage-card__icon"></i>`
    : '';
  const name = feature.definition
    ? `<span class="text-decoration-underline text-decoration-dotted cursor-help" data-bs-toggle="tooltip" data-bs-title="${escape(feature.definition)}">${escape(feature.name)}</span>`
      + `<span class="visually-hidden"> &mdash; ${escape(feature.definition)}</span>`
    : escape(feature.name);

  // Only an override ABOVE the plan is a gift worth naming; a lower one is
  // still the limit the card draws, with nothing to claim.
  const extra = feature.override !== null ? feature.override - feature.planLimit : 0;
  const credits = extra > 0
    ? `<span class="omega-chip omega-usage-card__credits">+${format(extra)} credits</span>`
    : '';

  let modifier = '';
  if (percent >= 80) {
    modifier = ' omega-usage-card--danger';
  } else if (percent >= 50) {
    modifier = ' omega-usage-card--warn';
  }

  const headline = isUnlimited
    ? 'Unlimited'
    : `${format(feature.used)} of ${format(feature.limit)}`;

  const bar = isUnlimited
    ? ''
    : `
          <div class="omega-usage-card__bar" role="progressbar"
               aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"
               aria-label="${escape(`${feature.name} used this month`)}">
            <div class="omega-usage-card__fill" style="width: ${percent}%"></div>
          </div>`;

  const foot = [
    feature.day.limit >= 0
      ? `<span>${format(feature.day.left)} of ${format(feature.day.limit)} left today</span>`
        + `<span>Day resets ${escape(nextReset('day').toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))}</span>`
      : '',
    isUnlimited
      ? ''
      : `<span>Month resets ${escape(nextReset('month').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span>`,
  ].join('');

  return `
        <div class="omega-usage-card${modifier}">
          <div class="omega-usage-card__head">
            <span class="omega-usage-card__name">${icon}${name}</span>${credits}
          </div>
          <div class="omega-usage-card__figure">${headline}</div>${bar}
          ${foot ? `<div class="omega-usage-card__foot">${foot}</div>` : ''}
        </div>
      `;
}

// A feature's value in the units it is counted in. The NAME is never derived
// here: the catalog holds it, so a brand that renames a
// feature renames it in one place.
function formatMetricValue(metricId, value) {
  if (metricId === 'storage' || metricId === 'bandwidth') {
    return formatBytes(value);
  }
  return value.toLocaleString();
}

function formatBytes(bytes, decimals = 2) {
  if (bytes === 0) {
    return '0 Bytes';
  }

  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}
