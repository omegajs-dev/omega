/**
 * Brand-fit filter for newsletter sources.
 *
 * Given a pool of raw newsletter sources and a brand's `marketing.newsletter.content`
 * config, asks an AI to score each source for brand fit (0-10), then drops
 * anything below the threshold. This prevents off-topic sources from leaking
 * into the structure generator.
 *
 * Fit scoring is a single AI call (one round-trip for the whole pool), using
 * the provider's own default model unless the config names one. Ahead of it each
 * source is checked by itself, and a harmful one is left out.
 */
const { redactTextForLog } = require('../../../../helpers/log-redaction.js');
const { sourceText } = require('./source-text.js');

const FIT_THRESHOLD = 6; // 0-10 scale; only sources scoring >= this make it through

const FILTER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scores'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'fit', 'reason'],
        properties: {
          id:     { type: 'string' },
          fit:    { type: 'integer', minimum: 0, maximum: 10 },
          reason: { type: 'string' },
        },
      },
    },
  },
};

/**
 * Score sources for brand fit and return only the ones above threshold.
 *
 * @param {object} args
 * @param {Array<object>} args.sources - raw source records
 * @param {object} args.brand - { name, description }
 * @param {object} args.newsletterConfig
 * @param {object} args.ai
 * @param {object} args.ctx
 * @returns {Promise<{kept: object[], scores: object[]}>}
 * @throws {Error} 503 when the sources could not be checked
 */
async function filterSources({ sources, brand, newsletterConfig, ai, ctx }) {
  if (!sources?.length) {
    return { kept: [], scores: [] };
  }

  const provider = newsletterConfig?.provider?.filter || 'openai';
  const model = newsletterConfig?.model?.filter || ai.defaultModel(provider);
  const startTime = Date.now();

  // Outside the `try` below, whose fallback would send on what could not be checked
  const harmless = await leaveOutHarmful(sources, { ai, ctx });

  if (!harmless.length) {
    return { kept: [], scores: [] };
  }

  ctx.log(`Newsletter filter: scoring ${harmless.length} sources (provider=${provider} threshold=${FIT_THRESHOLD})`);

  const systemPrompt = buildSystemPrompt(brand, newsletterConfig);
  const userPrompt = buildUserPrompt(harmless);

  let scores = [];
  let aiResult = null;

  try {
    aiResult = await ai.request({
      provider,
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user',   content: userPrompt },
      ],
      response: 'json',
      schema: FILTER_SCHEMA,
      maxTokens: 8000,
      temperature: 0.2,
    });

    scores = aiResult.content?.scores || [];

    if (!scores.length) {
      ctx.log(`Newsletter filter: AI returned no scores. Raw content: ${JSON.stringify(aiResult.content)?.slice(0, 500)}`);
    }
  } catch (e) {
    ctx.error(`Filter failed: ${redactTextForLog(e.message)}. Falling back to no filtering.`);
    return {
      kept: harmless,
      scores: [],
      meta: { provider, model, durationMs: Date.now() - startTime, error: e.message },
    };
  }

  // Index scores by source id
  const scoreById = new Map(scores.map((s) => [s.id, s]));

  // Log all scores up front for visibility (sorted highest fit first)
  const sortedScores = [...scores].sort((a, b) => b.fit - a.fit);
  for (const s of sortedScores) {
    ctx.log(`  fit=${s.fit} ${s.id} — ${s.reason}`);
  }

  // Keep sources scoring >= threshold; preserve original order
  const kept = harmless.filter((s) => {
    const score = scoreById.get(s.id);
    return score && score.fit >= FIT_THRESHOLD;
  });

  ctx.log(`Newsletter filter: kept ${kept.length}/${sources.length} sources (threshold=${FIT_THRESHOLD})`);

  return {
    kept,
    scores,
    meta: {
      provider,
      model,
      durationMs: Date.now() - startTime,
      threshold: FIT_THRESHOLD,
      sourcesIn: sources.length,
      sourcesKept: kept.length,
      tokens: aiResult?.tokens || null,
    },
  };
}

/**
 * The sources that the check finds harmless. Each is asked about by itself, with all that the two
 * steps after it send of it, so one bad article never stops the newsletter.
 */
async function leaveOutHarmful(sources, { ai, ctx }) {
  const found = await Promise.all(sources.map((source) => ai.isHarmful(`${JSON.stringify(entryOf(source))}\n\n${sourceText(source, 0)}`)));

  sources
    .filter((source, i) => found[i])
    .forEach(({ id }) => ctx.log(`Newsletter filter: left out ${id}, the check found it harmful`));

  return sources.filter((source, i) => !found[i]);
}

function buildSystemPrompt(brand, config) {
  const tone = config?.tone || 'professional';
  const instructions = config?.instructions || '';
  const categories = (config?.categories || []).join(', ') || 'general';

  return [
    `You evaluate which third-party newsletter content is on-brand for ${brand?.name || 'a brand'} to feature in their own newsletter.`,
    brand?.tagline     ? `\n${brand.name} tagline: ${brand.tagline}`         : '',
    brand?.description ? `\n${brand.name} description: ${brand.description}` : '',
    instructions       ? `\nNewsletter focus: ${instructions}`               : '',
    `\nContent categories this brand wants: ${categories}`,
    `\nIntended tone: ${tone}`,
    '',
    'The user will give you a JSON array of source articles (forwarded newsletter excerpts).',
    'For EACH source, judge whether the topic fits this brand\'s audience and assign a fit score 0–10:',
    '  10 = directly about this brand\'s domain — their audience definitely cares',
    '   7 = adjacent/related topic — plausible audience interest',
    '   4 = tangentially relevant',
    '   0 = off-topic — wrong audience or wrong domain',
    '',
    'Be honest and discerning — off-topic content should score low even if interesting.',
    'Fit is about whether THIS BRAND\'S audience would care, not about the article\'s general quality.',
    '',
    'Output schema: { "scores": [{ "id": string, "fit": integer, "reason": string }] }',
    'RULES:',
    '  • Use the EXACT id value from each input source (e.g. "-OsTDh6dAWqUQrcq7B3T"). Do NOT invent or rename ids.',
    '  • Return one entry per input source — same count, same ids.',
    '  • reason: one short sentence (≤20 words).',
  ].filter(Boolean).join('\n');
}

// A source's entry in the list the AI scores
function entryOf(source) {
  const raw = source.source || {};

  return {
    id: source.id,
    from: raw.from || source.from || '',
    subject: raw.subject || source.subject || '',
    categories: source.categories || (source.category ? [source.category] : []),
    preview: (raw.content || '').slice(0, 400).replace(/\s+/g, ' '),
  };
}

function buildUserPrompt(sources) {
  // Hand the AI a JSON array: it leaves no doubt about what the id is
  const payload = sources.map(entryOf);

  return `Score these ${sources.length} sources for brand fit. Return EXACTLY one score per source, using the "id" field verbatim from the input.\n\nInput sources:\n${JSON.stringify(payload, null, 2)}`;
}

module.exports = { filterSources, FILTER_SCHEMA };
