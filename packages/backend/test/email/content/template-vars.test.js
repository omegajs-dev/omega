/**
 * Test: the month, the season and the year a campaign's text is filled in with are UTC's,
 * whatever the clock of the machine shows: near midnight of a month's last day the two differ.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { resolveTemplateVars } = require('../../../dist/omega/libraries/email/template-vars.js');

// Fourteen hours ahead: the year is over here ten hours before it is in UTC
applyEnv({ TZ: 'Pacific/Kiritimati' });

describe('the values in braces of a campaign', () => {
  test('on New Year\'s Eve in UTC are the old year\'s, on a machine where the new one has begun', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T12:00:00.000Z') });
    assert.strictEqual(new Date().getFullYear(), 2027, 'the machine is in the new year');

    const { subject, utm } = resolveTemplateVars({ subject: '{holiday.name}, {date.full}', utm: { utm_campaign: 'sale_{date.month}_{date.year}' } }, {});

    assert.deepStrictEqual({ subject, utm }, { subject: 'Christmas, December 31, 2026', utm: { utm_campaign: 'sale_December_2026' } });
  });
});
