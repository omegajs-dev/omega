/**
 * Test: the model each newsletter step asks for (libraries/email/generators/lib/)
 *
 * A step whose brand names no model asks for one its provider's own table lists: a
 * name outside it may be refused, and is priced as another model. A model the brand
 * names is used as written. Each case runs the real step through the real `ai.request()`.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { filterSources } = require('../../../dist/omega/libraries/email/generators/lib/filter.js');
const { generateStructure } = require('../../../dist/omega/libraries/email/generators/lib/structure.js');
const { generateSectionImage } = require('../../../dist/omega/libraries/email/generators/lib/svg-illustrator.js');
const OpenAI = require('../../../dist/omega/libraries/ai/providers/openai.js');
const Anthropic = require('../../../dist/omega/libraries/ai/providers/anthropic.js');
const ClaudeCode = require('../../../dist/omega/libraries/ai/providers/claude-code.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { modelServer } = require('../../lib/_model-server.js');

const PROVIDERS = { openai: OpenAI, anthropic: Anthropic, 'claude-code': ClaudeCode };

const SOURCES = [{
  id: 'src_1',
  subject: 'Platforms tighten identity checks',
  content: 'Three platforms now verify business identity.',
  ai: { headline: 'Platforms tighten identity checks', summary: 'Three platforms now verify business identity.', takeaways: ['Document attribution'] },
}];

// Each step: a reply it accepts, and the run of it that answers its own `meta`
const STEPS = {
  filter: {
    reply: '{"scores":[{"id":"src_1","fit":9,"reason":"on brand"}]}',
    run: async (options) => (await filterSources({ ...options, sources: SOURCES })).meta,
  },
  structure: {
    reply: JSON.stringify(require('../../fixtures/email/clean.json')),
    run: async (options) => (await generateStructure({ ...options, sources: SOURCES }))._meta,
  },
  svg: {
    reply: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#5B5BFF"/></svg>',
    run: async (options) => (await generateSectionImage({ ...options, imagePrompt: 'A box.' })).meta,
  },
};

/** Run one step for a brand on this provider and, when it names one, this model: the model asked for, and the one its `meta` names. */
async function runStep(t, { step, provider, model }) {
  const requests = modelServer(t, [STEPS[step].reply]);
  const { ctx } = ownContext(ownOmega());
  const meta = await STEPS[step].run({
    brand: { id: 'acme', name: 'Acme', color: { primary: '#5B5BFF', secondary: '#1E1E2A' } },
    newsletterConfig: { template: 'clean', provider: { [step]: provider }, ...(model ? { model: { [step]: model } } : {}) },
    ai: ctx.ai,
    ctx,
  });

  return { asked: requests[0].body.model, named: meta.model };
}

describe('Newsletter steps: the model a brand that names none gets', () => {
  for (const [provider, { _internals }] of Object.entries(PROVIDERS)) {
    for (const step of Object.keys(STEPS)) {
      test(`${provider}: the ${step} step asks for a model the provider's table lists, and its meta names it`, async (t) => {
        const { asked, named } = await runStep(t, { step, provider });

        assert.ok(Object.hasOwn(_internals.MODEL_TABLE, asked), `the table lists no "${asked}"`);
        assert.strictEqual(named, asked);
      });
    }
  }

  for (const step of Object.keys(STEPS)) {
    test(`anthropic: the ${step} step asks for Claude's one default`, async (t) => {
      const { asked } = await runStep(t, { step, provider: 'anthropic' });

      assert.strictEqual(asked, 'claude-opus-5-6');
    });
  }

  test('openai: the svg step asks for the model tuned for markup', async (t) => {
    const { asked } = await runStep(t, { step: 'svg', provider: 'openai' });

    assert.strictEqual(asked, 'gpt-5.3-codex');
  });
});

describe('Newsletter steps: the model a brand names', () => {
  for (const step of Object.keys(STEPS)) {
    test(`the ${step} step asks for it as written`, async (t) => {
      const { asked } = await runStep(t, { step, provider: 'anthropic', model: 'a-model-the-brand-picked' });

      assert.strictEqual(asked, 'a-model-the-brand-picked');
    });
  }
});
