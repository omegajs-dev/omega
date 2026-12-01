// Tests for the ai service (#639) — the ONE key per AI provider, asked once.
// The service provisions nothing: its whole job is the setup contract's gate
// for OPENAI_API_KEY / ANTHROPIC_API_KEY, so a brand that wants AI pastes
// them mid-walk and a brand that does not answers Disable once. Both keys are
// OPTIONAL (`gates: false`) — preflight never gates a run on them.

const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { missingEnvKeys } = require('@omega.js/config');
const { REQUIRES, SERVICE_ORDER, OPERATIONS, serviceInputs, serviceInputSpec } = require('../src/config.js');
const { run } = require('../src/services/ai/index.js');
const { makeBrandRoot, readConfigSource } = require('./lib/config-fixture.js');
const { openTtyPrompt } = require('./lib/interactive.js');

const KEYS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];
const DOWN = '\x1B[B';

function cleanup() {
  for (const name of KEYS) delete process.env[name];
}

/** Stub the real browser launch — pressEnterToOpen's seam. */
function stubBrowser() {
  const promptModule = require('@omega.js/devkit/prompt');
  const real = promptModule.openInBrowser;
  const opened = [];

  promptModule.openInBrowser = (url) => { opened.push(url); return true; };

  return { opened, restore: () => { promptModule.openInBrowser = real; } };
}

// Both keys are asked only of a brand with a backend, the one target reading both
const BACKEND_BRAND = { targets: { backend: { type: 'backend' } } };

function context(brandRoot, brandConfig = BACKEND_BRAND, options = {}) {
  return {
    brandId: 'b',
    brandRoot,
    brandConfig,
    operations: OPERATIONS.ai,
    options,
  };
}

describe('ai', () => {
  test('ai: the registry declares both provider keys as OPTIONAL inputs', () => {
    const declaration = REQUIRES.ai;
    const inputs = serviceInputs('ai');

    expect(declaration.label).toBe('AI providers');
    expect(declaration.disablePath).toBe('ai.enabled');
    expect(inputs.map((entry) => entry.name)).toStrictEqual(KEYS);

    for (const entry of inputs) {
      expect(entry.prompted, `${entry.name} is collected mid-run on a TTY`).toBe(true);
      expect(entry.gates, `${entry.name} is optional — preflight never gates on it`).toBe(false);
    }

    // What each key IS and where it is minted comes from the env SCHEMA, its one
    // home (#867); the spec is where the schema's half meets the registry's
    for (const input of serviceInputSpec('ai').inputs) {
      expect(input.url, `${input.name} names the page that mints it`).toMatch(/^https:\/\//);
      expect(input.hint, `${input.name} says what to make there`).toBeTruthy();
    }

    // The ask mirrors the service's own gate: absence means ask
    const asked = (config) => missingEnvKeys({ ...config, targets: { backend: { type: 'backend' } } }, {}, { verb: 'manage' })
      .filter((row) => row.service === 'ai')
      .map((row) => row.key)
      .sort();
    expect(asked({})).toStrictEqual([...KEYS].sort());
    expect(asked({ ai: { enabled: false } })).toStrictEqual([]);

    expect(SERVICE_ORDER.includes('ai'), 'the walk runs it').toBeTruthy();
    expect(serviceInputSpec('ai').inputs.map((entry) => entry.name)).toStrictEqual(KEYS);
  });

  test('ai: both keys already in the environment → nothing asked', async () => {
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    for (const name of KEYS) process.env[name] = 'already-set';

    try {
      const result = await run(context(brandRoot));
      expect(result.status).toBe('success');
      expect(fs.existsSync(path.join(brandRoot, '.env')), 'nothing was written').toBe(false);
    } finally {
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('ai: PROVIDE → both keys land in the brand .env and export for this run', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    fs.writeFileSync(path.join(brandRoot, '.env'), 'EXISTING_KEY="keep-me"\n');

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const running = run(context(brandRoot));
      await tty.answer('Set up now?', '\r');                       // Provide
      await tty.answer('Press Enter to open the OpenAI API key page', '\r');
      await tty.answer('Paste OPENAI_API_KEY', 'openai-fixture\r');
      await tty.answer('Press Enter to open the Anthropic API key page', '\r');
      await tty.answer('Paste ANTHROPIC_API_KEY', 'anthropic-fixture\r');
      const result = await running;

      expect(result.status).toBe('success');
      expect(process.env.OPENAI_API_KEY).toBe('openai-fixture');
      expect(process.env.ANTHROPIC_API_KEY).toBe('anthropic-fixture');

      const env = fs.readFileSync(path.join(brandRoot, '.env'), 'utf8');
      expect(env).toMatch(/EXISTING_KEY="keep-me"/);
      expect(env).toMatch(/OPENAI_API_KEY="openai-fixture"/);
      expect(env).toMatch(/ANTHROPIC_API_KEY="anthropic-fixture"/);
      // Providing never disables anything
      expect(readConfigSource(brandRoot)).not.toMatch(/enabled/);
      expect(browser.opened).toStrictEqual([
        'https://platform.openai.com/api-keys',
        'https://console.anthropic.com/settings/keys',
      ]);
    } finally {
      tty.close();
      browser.restore();
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('ai: DISABLE → ai.enabled: false lands in omega.json5 and nothing asks again', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n  // keep me\n  ai: {},\n}\n');
    const brandConfig = { brand: { id: 'b' }, ai: {}, ...BACKEND_BRAND };

    const tty = openTtyPrompt();
    try {
      const running = run(context(brandRoot, brandConfig));
      await tty.answer('Set up now?', `${DOWN}${DOWN}\r`);          // Disable
      const result = await running;

      expect(result.status).toBe('skipped');
      expect(result.reason).toMatch(/ai\.enabled/);
      expect(result.missingEnv).toStrictEqual(KEYS);

      const source = readConfigSource(brandRoot);
      expect(source).toMatch(/enabled: false/);
      expect(source).toMatch(/\/\/ keep me/);
      expect(brandConfig.ai.enabled).toBe(false);
      expect(process.env.OPENAI_API_KEY).toBe(undefined);
    } finally {
      tty.close();
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('ai: a disabled brand skips before any gate opens', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n  ai: { enabled: false },\n}\n');

    const tty = openTtyPrompt();
    try {
      const result = await run(context(brandRoot, { ai: { enabled: false } }));
      expect(result.status).toBe('skipped');
      expect(result.reason).toMatch(/ai\.enabled/);
    } finally {
      tty.close();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('ai: a non-interactive run never prompts — it names the keys and moves on', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    try {
      const result = await run(context(brandRoot, BACKEND_BRAND, { dryRun: true }));
      expect(result.status).toBe('skipped');
      expect(result.missingEnv).toStrictEqual(KEYS);
      expect(fs.existsSync(path.join(brandRoot, '.env'))).toBe(false);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });
});
