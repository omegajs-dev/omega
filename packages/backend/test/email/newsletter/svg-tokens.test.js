/**
 * Test: newsletter SVG illustrator token accounting
 * (libraries/email/generators/lib/svg-illustrator.js)
 *
 * The illustrator retries once when a model returns no usable <svg>, and every
 * attempt reports only ITS OWN usage, so the section meta accumulates them all:
 * a discarded attempt's cost still reaches the newsletter's aggregateTotals.
 *
 * Driven by the real `test` AI provider (directives scripted into the image
 * prompt) on a Context of a REAL Omega instance booted from the bundled
 * fixture: no paid API call, no mock, and no emulator needed.
 */
const { generateSectionImage } = require('../../../dist/omega/libraries/email/generators/lib/svg-illustrator.js');
const Context = require('../../../dist/omega/context.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// Scripted reply with no <svg> in it, so BOTH attempts of the retry loop run
// and the placeholder illustration is what comes back
const NO_SVG_PROMPT = '[[reply:a description, not markup]]';

const NEWSLETTER_CONFIG = { provider: { svg: 'test' }, model: { svg: 'test' } };
const BRAND = { name: 'OMEGA Playground', color: { primary: '#5B5BFF', secondary: '#1E1E2A' } };

describe('Newsletter SVG illustrator (retry token accounting)', () => {
  test('svg-retry-attempts-accumulate-into-the-section-tokens', async () => {
    const ctx = new Context(bootOmega());
    const ai = ctx.ai;

    const result = await generateSectionImage({
      imagePrompt: NO_SVG_PROMPT,
      brand: BRAND,
      newsletterConfig: NEWSLETTER_CONFIG,
      ai: ai,
      ctx: ctx,
    });

    assert.strictEqual(result.meta.attempts, 2, 'both attempts ran');
    assert.strictEqual(result.fallback, true, 'no usable svg, placeholder illustration used');
    assert.strictEqual(result.meta.tokens.total.count > 0, true, 'usage accounted');
    assert.deepStrictEqual(result.meta.tokens, ai.tokens, 'section meta carries every attempt the AI instance spent, not just the last');
  });
});
