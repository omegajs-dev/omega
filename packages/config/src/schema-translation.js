/**
 * Schema rules for `translation`: the switch, the languages, the AI provider
 * and the page routes a brand translates (docs/shared/translation.md).
 */

// The page routes a brand translates when it says nothing: the whole site except the
// blog. Named here, beside the rule that defaults to it, because the web build's matcher
// reads the same constant (schema.js re-exports it).
const TRANSLATION_INCLUDE_DEFAULT = ['**', '!blog/**'];

const TRANSLATION_RULES = [
  {
    path:        'translation.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'Master switch (default true). Translation only runs when languages is non-empty.',
  },
  {
    path:        'translation.default',
    type:        'string',
    required:    false,
    default:     'en',
    description: "Source language code (default 'en'). Drives <html lang>, og:locale, and the default hreflang.",
  },
  {
    path:        'translation.languages',
    type:        'array',
    itemType:    'string',
    required:    false,
    description: "Target language codes (e.g. ['es', 'fr']). Empty/absent = translation off. Validated against @omega.js/devkit/translate's language SSOT.",
  },
  {
    path:        'translation.providers',
    type:        'object',
    required:    false,
    description: "AI translation provider, keyed by name; presence picks the engine ({ claude: {} } or { chatgpt: {} }). 'claude' (the default when the block is absent) rides the local Claude Code install with no API key; 'chatgpt' uses the OpenAI API via OPENAI_API_KEY in env.",
  },
  {
    path:        'translation.model',
    type:        'string',
    required:    false,
    description: "Model override for the chosen provider (defaults: claude → 'sonnet' alias, chatgpt → 'gpt-5.4-nano').",
  },
  {
    path:        'translation.include',
    type:        'boolean|array',
    itemType:    'string',
    required:    false,
    default:     TRANSLATION_INCLUDE_DEFAULT,
    // Resolution only: the list is the FRAMEWORK's answer to "what is worth
    // paying a provider for", and a copy in every brand config is a copy that
    // drifts from it. A brand that wants a different answer writes one.
    materialize: false,
    description: "Web only: the page routes to translate, as `true` (every route, the list ['**']), `false` (none, the list []) or globs with `!` negation, read in order like a .gitignore: the LAST pattern that matches a route decides it, and a route no pattern matches is not translated. A folder pattern covers the folder itself (`!blog/**` excludes `/blog` and everything under it). The default ['**', '!blog/**'] translates the whole site except the blog, which is where the words (and the cost) pile up. A brand value REPLACES the default outright. A page overrides it for itself with `translation.include` in its own frontmatter: the same key, the same shape, one level down, answered for the page's own URL (docs/web/frontmatter.md). The framework's own default pages carry their own exclusion and are never in this value's hands.",
  },
];

module.exports = { TRANSLATION_RULES, TRANSLATION_INCLUDE_DEFAULT };
