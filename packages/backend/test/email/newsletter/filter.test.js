/**
 * Test: the newsletter's source filter when the model's reply holds no scores
 * (libraries/email/generators/lib/filter.js)
 *
 * A reply nobody can read is a failed step, never a verdict on the sources: every
 * source is kept, on every provider, so the newsletter still goes out.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { filterSources } = require('../../../dist/omega/libraries/email/generators/lib/filter.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { REAL_PROVIDERS, modelServer } = require('../../lib/_model-server.js');

const SOURCES = [
  { id: 'src_1', subject: 'Platforms tighten identity checks', content: 'Three platforms now verify business identity.' },
  { id: 'src_2', subject: 'A new upload checkbox', content: 'Uploads now ask whether a tool helped.' },
];

describe('Newsletter filter: a reply with no JSON', () => {
  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: every source is kept and the error names the provider`, async (t) => {
      modelServer(t, ['I cannot score these.']);
      const { ctx } = ownContext(ownOmega());

      const { kept, meta } = await filterSources({
        sources: SOURCES,
        brand: { id: 'acme', name: 'Acme' },
        newsletterConfig: { provider: { filter: provider } },
        ai: ctx.ai,
        ctx,
      });

      assert.deepStrictEqual(kept.map((source) => source.id), ['src_1', 'src_2']);
      assert.match(meta.error, new RegExp(`^${provider} sent no readable JSON: `));
    });
  }
});
