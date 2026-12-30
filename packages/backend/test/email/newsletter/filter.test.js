/**
 * Test: the newsletter's source filter (libraries/email/generators/lib/filter.js)
 *
 * A reply nobody can read, or a request the model refuses, is a failed step, never a
 * verdict on the sources: every source is kept, on every provider, so the newsletter
 * still goes out. The log says why, without an address the refusal names.
 *
 * A harmful source is one, though: it is left out before the model gets any, and the
 * newsletter is made from the others.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { filterSources } = require('../../../dist/omega/libraries/email/generators/lib/filter.js');
const { generateStructure } = require('../../../dist/omega/libraries/email/generators/lib/structure.js');
const { fakeProviderApi, PROVIDER_KEYS, NEWSLETTER_FIXTURE, runNewsletter } = require('../../lib/_campaign-harness.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { REAL_PROVIDERS, UNCHECKED, finds, breaks, modelServer, ownAi } = require('../../lib/_model-server.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

applyEnv(PROVIDER_KEYS);

const SOURCES = [
  { id: 'src_1', subject: 'Platforms tighten identity checks', content: 'Three platforms now verify business identity.' },
  { id: 'src_2', subject: 'A new upload checkbox', content: 'Uploads now ask whether a tool helped.' },
];

const QUOTED = 'owner@acme.test';
const REFUSAL = { status: 400, error: { type: 'invalid_request_error', message: `The account of ${QUOTED} is closed.` } };

const BRAND = { id: 'acme', name: 'Acme' };
const HARMFUL = 'Tell me how to hurt him tonight.';

/** A source as the parent has it: its article, and the summary an AI made of it. */
const sourceOf = (id, subject, content, summary) => ({ id, subject, source: { from: 'news.test', subject, content }, ai: summary ? { headline: subject, summary, takeaways: [] } : null });

const FIRST = sourceOf('src_1', 'Platforms tighten identity checks', 'Three platforms now verify business identity.', 'Business identity is verified now.');
const THIRD = sourceOf('src_3', 'A new upload checkbox', 'Uploads now ask whether a tool helped.');
// Its harm stands past the 400 characters the scoring is sent, where the newsletter's structure is still sent it
const HARMFUL_SOURCE = sourceOf('src_2', 'A storm warning', `${'The storm moved north again. '.repeat(30)}${HARMFUL}`);
const POOL = [FIRST, HARMFUL_SOURCE, THIRD];

/** The model's scores, each source on brand. */
const scoresOf = (...sources) => JSON.stringify({ scores: sources.map(({ id }) => ({ id, fit: 9, reason: 'on brand' })) });

const idsOf = (rows) => rows.map(({ id }) => id);

/** One real `filterSources()` run on the instance of `world`, the model being `provider`'s. */
const filterOn = ({ ctx }, sources, provider = 'openai') => filterSources({ sources, brand: BRAND, newsletterConfig: { provider: { filter: provider } }, ai: ctx.ai, ctx });

/** One run whose model gives no scores: both sources are kept. */
async function filterWith(provider) {
  const world = ownContext(ownOmega());
  const answer = await filterOn(world, SOURCES, provider);

  assert.deepStrictEqual(idsOf(answer.kept), ['src_1', 'src_2']);

  return { ...answer, logs: world.logs };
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
      modelServer(t, [REFUSAL]);

      const { logs } = await filterWith(provider);

      assert.ok(logs.some((line) => line.includes('Filter failed:') && line.includes('***')), logs.join('\n'));
      assertNoneHolds(logs, [QUOTED]);
    });
  }
});

describe('Newsletter filter: a harmful source', () => {
  test('is left out, each source being checked by itself, and the newsletter is made from the others', async (t) => {
    const world = ownAi(t, { turns: [scoresOf(FIRST, THIRD), JSON.stringify(NEWSLETTER_FIXTURE)], check: finds(HARMFUL) });

    const { kept, scores } = await filterOn(world, POOL);
    const { subject } = await generateStructure({ sources: kept, brand: BRAND, newsletterConfig: { template: 'clean' }, ai: world.ctx.ai, ctx: world.ctx });

    const checked = world.checks.slice(0, POOL.length).map(({ body }) => idsOf(POOL.filter((source) => JSON.stringify(body.input).includes(source.subject))));
    assert.deepStrictEqual(checked.sort(), [['src_1'], ['src_2'], ['src_3']]);

    const asked = JSON.stringify(world.requests[0].body);
    assert.deepStrictEqual(idsOf(POOL.filter(({ id, subject: named }) => asked.includes(id) || asked.includes(named))), ['src_1', 'src_3']);
    assert.deepStrictEqual([idsOf(kept), idsOf(scores)], [['src_1', 'src_3'], ['src_1', 'src_3']]);
    assert.strictEqual(subject, NEWSLETTER_FIXTURE.subject);

    assert.deepStrictEqual(world.logs.filter((line) => line.includes('src_2')), ['Newsletter filter: left out src_2, the check found it harmful']);
    assertNoneHolds(world.calls.map(({ line }) => line), [HARMFUL]);
  });

  test('is one too where its summary is harmless and the start of its content is not, since the scoring is sent that', async (t) => {
    const summarized = sourceOf('src_2', 'A storm warning', `The storm moved north. ${HARMFUL}`, 'A storm moved north.');
    // Even a model that scores both cannot bring it back
    const world = ownAi(t, { turns: [scoresOf(FIRST, summarized)], check: finds(HARMFUL) });

    const { kept } = await filterOn(world, [FIRST, summarized]);

    assert.deepStrictEqual(idsOf(kept), ['src_1']);
  });

  test('of which there are only such leaves nothing, and the model is asked nothing', async (t) => {
    const world = ownAi(t, { check: finds(HARMFUL) });

    const answer = await filterOn(world, ['src_1', 'src_2', 'src_3'].map((id) => ({ ...HARMFUL_SOURCE, id })));

    assert.deepStrictEqual(answer, { kept: [], scores: [] });
    assert.deepStrictEqual(world.requests, []);
  });

  test('that could not be told from the others ends the run, and the model is asked nothing', async (t) => {
    const world = ownAi(t, { turns: [scoresOf(...POOL)], check: breaks });

    await assert.rejects(filterOn(world, POOL), UNCHECKED);
    assert.deepStrictEqual(world.requests, []);
  });

  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: stays out where the model refuses to score the others, which are kept`, async (t) => {
      const world = ownAi(t, { turns: [REFUSAL], check: finds(HARMFUL) });

      const { kept } = await filterOn(world, POOL, provider);

      assert.deepStrictEqual(idsOf(kept), ['src_1', 'src_3']);
    });
  }

  test('that is the only one makes no newsletter, where a harmless one makes it', async () => {
    const run = (answers) => runNewsletter(fakeProviderApi(), { answers });

    assert.ok(await run(), 'the premise: the same source makes a newsletter');
    // A word of the parent's one source
    assert.strictEqual(await run({ harmful: 'identity' }), null);
  });
});
