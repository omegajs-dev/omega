/**
 * Compatibility shim: `require('./libraries/openai.js')` answers the OpenAI
 * provider class from `libraries/ai/providers/openai.js`. The unified surface
 * is `libraries/ai/index.js`, and new code should use it:
 *
 *   const ai = ctx.ai;
 *   await ai.request({ provider: 'openai' | 'anthropic', ... });
 */
module.exports = require('./ai/providers/openai.js');
