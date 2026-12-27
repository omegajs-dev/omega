/**
 * Test: the newsletter's source filter when the model gives no scores
 * (libraries/email/generators/lib/filter.js)
 *
 * A reply nobody can read, or a request the model refuses, is a failed step, never a
 * verdict on the sources: every source is kept, on every provider, so the newsletter
 * still goes out. The log says why, without an address the refusal names.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { filterSources } = require('../../../dist/omega/libraries/email/generators/lib/filter.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { REAL_PROVIDERS, modelServer } = require('../../lib/_model-server.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

const SOURCES = [
  { id: 'src_1', subject: 'Platforms tighten identity checks', content: 'Three platforms now verify business identity.' },
  { id: 'src_2', subject: 'A new upload checkbox', content: 'Uploads now ask whether a tool helped.' },
];

const QUOTED = 'owner@acme.test';

/** One real `filterSources()` run on an instance of the case's own. */
async function filterWith(provider) {
  const { ctx, logs } = ownContext(ownOmega());
  const answer = await filterSources({
    sources: SOURCES,
    brand: { id: 'acme', name: 'Acme' },
    newsletterConfig: { provider: { filter: provider } },
    ai: ctx.ai,
    ctx,
  });

  assert.deepStrictEqual(answer.kept.map((source) => source.id), ['src_1', 'src_2']);

  return { ...answer, logs };
}

describe('Newsletter filter: a reply with no JSON', () => {
  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: every source is kept and the error names the provider`, async (t) => {
      modelServer(t, ['I cannot score these.']);

      const { meta } = await filterWith(provider);

      assert.match(meta.error, new RegExp(`^${provider} sent no readable JSON: `));
    });
  }
});

describe('Newsletter filter: a request the model refuses', () => {
  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: every source is kept, and no line holds the address the refusal names`, async (t) => {
      t.mock.method(globalThis, 'fetch', async () => Response.json(
        { type: 'error', error: { type: 'invalid_request_error', message: `The account of ${QUOTED} is closed.` } },
        { status: 400 },
      ));

      const { logs } = await filterWith(provider);

      assert.ok(logs.some((line) => line.includes('Filter failed:') && line.includes('***')), logs.join('\n'));
      assertNoneHolds(logs, [QUOTED]);
    });
  }
});
