/**
 * The cells of the admin database explorer's table: which fields of a document it shows, and how
 * a value is drawn there.
 */

import omega from '@omega.js/web/runtime';

const MAX_DISPLAY_COLUMNS = 4;

/**
 * Get top-level keys to display as columns
 * @param {object} data - a document's
 * @returns {string[]} the common useful fields first, a nested one as its dot-separated path
 */
export function getDisplayColumns(data) {
  if (!data || typeof data !== 'object') {
    return [];
  }

  const keys = Object.keys(data);
  // Prioritize common useful fields
  const priority = ['auth.email', 'email', 'name', 'title', 'status', 'type'];
  const sorted = [];

  // Check for nested priority fields
  priority.forEach((key) => {
    if (key.includes('.')) {
      if (getNestedValue(data, key) !== undefined) {
        sorted.push(key);
      }
    } else if (keys.includes(key)) {
      sorted.push(key);
    }
  });

  // Add remaining top-level keys
  keys.forEach((key) => {
    if (!sorted.includes(key) && sorted.length < MAX_DISPLAY_COLUMNS) {
      sorted.push(key);
    }
  });

  return sorted.slice(0, MAX_DISPLAY_COLUMNS);
}

/**
 * Get nested value from an object by dot-separated path
 * @param {object} obj
 * @param {string} path
 * @returns {*} undefined when there is none
 */
export function getNestedValue(obj, path) {
  return path.split('.').reduce((current, key) => {
    return current?.[key];
  }, obj);
}

/**
 * Render a cell value for display
 * @param {*} value - as Firestore hands it over
 * @returns {string} its markup, the value escaped
 */
export function renderCellValue(value) {
  if (value === null || value === undefined) {
    return '<span class="text-muted">null</span>';
  }

  if (typeof value === 'boolean') {
    return `<span class="omega-chip ${value ? 'omega-chip--accent' : ''}">${value}</span>`;
  }

  if (typeof value === 'number') {
    // Check if it looks like a UNIX timestamp (reasonable range)
    if (value > 1000000000 && value < 10000000000) {
      return `<span title="${omega.utilities.escapeHTML(value)}">${omega.utilities.escapeHTML(new Date(value * 1000).toLocaleDateString())}</span>`;
    }
    return omega.utilities.escapeHTML(value.toLocaleString());
  }

  if (typeof value === 'object') {
    if (value.toDate && typeof value.toDate === 'function') {
      return omega.utilities.escapeHTML(value.toDate().toLocaleDateString());
    }
    return `<span class="text-muted">{...}</span>`;
  }

  const str = String(value);
  if (str.length > 40) {
    return omega.utilities.escapeHTML(`${str.substring(0, 40)}...`);
  }

  return omega.utilities.escapeHTML(str);
}
