/**
 * Test: a newsletter picture the model refuses to draw
 * (libraries/email/generators/lib/image-illustrator.js and svg-illustrator.js)
 *
 * The section gets its placeholder and the newsletter goes on. The log says what the
 * model said, without an address it names. The model's server alone is stood in for.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const image = require('../../../dist/omega/libraries/email/generators/lib/image-illustrator.js');
const svg = require('../../../dist/omega/libraries/email/generators/lib/svg-illustrator.js');
const { ownAi } = require('../../lib/_model-server.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

const QUOTED = 'owner@acme.test';
const REFUSAL = { status: 400, error: { message: `The account of ${QUOTED} is closed.` } };

describe('A newsletter picture the model refuses to draw', () => {
  for (const [what, { generateSectionImage }, said] of [
    ['an image', image, 'Image generation attempt 2 failed:'],
    ['an SVG', svg, 'SVG generation attempt 2 failed:'],
  ]) {
    test(`${what}: the placeholder stands in, and no line holds the address the refusal names`, async (t) => {
      const { ctx, logs } = ownAi(t, { turns: [REFUSAL, REFUSAL] });

      const { fallback } = await generateSectionImage({
        imagePrompt: 'A harbour at dawn',
        brand: { name: 'Acme', color: '#5B5BFF' },
        newsletterConfig: { provider: { svg: 'openai' } },
        ai: ctx.ai,
        ctx,
      });

      assert.strictEqual(fallback, true);
      assert.ok(logs.some((line) => line.includes(said) && line.includes('***')), logs.join('\n'));
      assertNoneHolds(logs, [QUOTED]);
    });
  }
});
