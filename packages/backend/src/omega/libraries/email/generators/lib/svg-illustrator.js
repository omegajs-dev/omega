/**
 * SVG illustrator: the AI authors one SVG per section, rasterized to PNG.
 * `newsletterConfig.provider.svg` picks the provider, and `model.svg` the model.
 *
 * Answers the raw SVG string (for debugging) and the PNG buffer (for embedding), and
 * writes no file: that is the caller's.
 */
const { Resvg } = require('@resvg/resvg-js');
const { emptyTokens, addTokens } = require('../../../ai/tokens.js');
const { emailTheme } = require('./email-theme.js');
const { redactTextForLog } = require('../../../../helpers/log-redaction.js');

const DEFAULT_PROVIDER = 'openai';

// The one default that is not the provider's own: SVG is structured markup, which the
// Codex family is tuned for
const SVG_MODELS = {
  openai: 'gpt-5.3-codex',
};

const PNG_WIDTH = 800; // 2x display width of 400px container

/**
 * Generate one illustration for a section.
 *
 * @param {object} args
 * @param {string} args.imagePrompt - Visual description from the structure
 * @param {object} args.brand - { name, color }
 * @param {object} args.newsletterConfig - marketing.newsletter.content
 * @param {object} args.ai - AI instance
 * @param {object} args.ctx - @omega.js/backend ctx
 * @returns {Promise<{svg: string, png: Buffer, fallback: boolean}>}
 */
async function generateSectionImage({ imagePrompt, brand, newsletterConfig, ai, ctx }) {
  const provider = newsletterConfig?.provider?.svg || DEFAULT_PROVIDER;
  const model = newsletterConfig?.model?.svg || SVG_MODELS[provider] || ai.defaultModel(provider);
  const startTime = Date.now();

  const theme = emailTheme({ brand, newsletterConfig });
  const systemPrompt = buildSvgSystemPrompt(theme);
  const userPrompt = imagePrompt || 'An abstract geometric illustration representing the topic.';

  let svg = '';
  let fallback = false;
  let attempts = 0;

  // Every attempt reports its OWN usage, so a discarded first attempt still
  // cost money — accumulate, never overwrite, or the newsletter totals under-report
  let tokens = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    attempts++;
    try {
      const result = await ai.request({
        provider,
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user',   content: userPrompt },
        ],
        response: 'text',
        maxTokens: 2000,
        temperature: attempt === 0 ? 0.8 : 0.4,
        moderate: false,
      });

      tokens = addTokens(tokens || emptyTokens(), result.tokens);
      svg = extractSvg(result.content);

      if (svg) {
        break;
      }

      ctx.log(`SVG generation attempt ${attempt + 1} returned no valid <svg>`);
    } catch (e) {
      ctx.error(`SVG generation attempt ${attempt + 1} failed: ${redactTextForLog(e.message)}`);
    }
  }

  let png;

  if (svg) {
    try {
      png = rasterize(svg);
    } catch (e) {
      ctx.error(`SVG rasterization failed, using fallback: ${e.message}`);
      svg = buildPlaceholderSvg(theme);
      png = rasterize(svg);
      fallback = true;
    }
  } else {
    svg = buildPlaceholderSvg(theme);
    png = rasterize(svg);
    fallback = true;
  }

  return {
    svg,
    png,
    fallback,
    meta: {
      provider,
      model,
      durationMs: Date.now() - startTime,
      attempts,
      fallback,
      tokens: tokens,
    },
  };
}

function buildSvgSystemPrompt(theme) {
  return [
    'You are an SVG illustrator. Produce a single self-contained SVG illustration.',
    '',
    'STRICT REQUIREMENTS:',
    '- viewBox="0 0 800 400"',
    '- No <text>, no <foreignObject>, no <script>, no <image>, no external references',
    '- Use only: <rect>, <circle>, <ellipse>, <path>, <line>, <polyline>, <polygon>, <g>',
    '- Maximum 20 shape elements total',
    '- No filters, no gradients beyond simple <linearGradient>',
    '- Output ONLY the SVG element. No markdown fences, no preamble, no explanation.',
    '',
    'PALETTE (use these colors exclusively):',
    `- Primary:   ${theme.fillColor}`,
    `- Secondary: ${theme.secondaryColor}`,
    `- Accent:    ${theme.accentColor}`,
    '- Background: #FFFFFF',
    '',
    'STYLE: Flat, geometric, modern, minimal. Think Stripe, Linear, or Vercel marketing illustrations.',
    'COMPOSITION: Centered subject, balanced negative space, no busy clutter.',
  ].join('\n');
}

function extractSvg(text) {
  if (!text || typeof text !== 'string') {
    return null;
  }

  // Strip markdown fences
  const cleaned = text.trim().replace(/^```(?:svg|xml)?\s*/i, '').replace(/\s*```$/i, '');

  // Find first <svg ... > ... </svg>
  const match = cleaned.match(/<svg[\s\S]*?<\/svg>/i);

  if (!match) {
    return null;
  }

  return match[0];
}

function buildPlaceholderSvg(theme) {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400">',
    `  <rect width="800" height="400" fill="${theme.accentColor}"/>`,
    `  <circle cx="400" cy="200" r="120" fill="${theme.fillColor}" opacity="0.85"/>`,
    `  <circle cx="320" cy="160" r="60"  fill="${theme.secondaryColor}" opacity="0.7"/>`,
    `  <rect   x="480" y="240" width="120" height="80" fill="${theme.fillColor}" opacity="0.4"/>`,
    '</svg>',
  ].join('\n');
}

function rasterize(svgString) {
  const resvg = new Resvg(svgString, {
    fitTo: { mode: 'width', value: PNG_WIDTH },
    background: 'rgba(0,0,0,0)',
  });

  return resvg.render().asPng();
}

module.exports = { generateSectionImage, rasterize };
