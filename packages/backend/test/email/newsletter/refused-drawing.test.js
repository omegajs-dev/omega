/**
 * Test: a newsletter picture the model refuses to draw
 * (libraries/email/generators/lib/image-illustrator.js and svg-illustrator.js)
 *
 * The section gets its placeholder and the newsletter goes on. The log says what the
 * model said, without an address it names. The model's server alone is stood in for.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const image = require('../../../dist/omega/libraries/email/generators/lib/image-illustrator.js');
const svg = require('../../../dist/omega/libraries/email/generators/lib/svg-illustrator.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

applyEnv({ OPENAI_API_KEY: 'key-of-the-case' });

const QUOTED = 'owner@acme.test';

describe('A newsletter picture the model refuses to draw', () => {
  for (const [what, { generateSectionImage }, said] of [
    ['an image', image, 'Image generation attempt 2 failed:'],
    ['an SVG', svg, 'SVG generation attempt 2 failed:'],
  ]) {
    test(`${what}: the placeholder stands in, and no line holds the address the refusal names`, async (t) => {
      t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: `The account of ${QUOTED} is closed.` } }, { status: 400 }));
      const { ctx, logs } = ownContext(ownOmega());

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
