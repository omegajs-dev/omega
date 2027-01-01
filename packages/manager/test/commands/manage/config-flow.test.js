// Tests for src/lib/config-flow.js, the config-landing interactive flows.
//
// Interactive paths drive REAL inquirer prompts through the fake-TTY
// harness; devkit's one opener is replaced for the case (workspace symlinks
// resolve to one module instance, so the opener replaced here is the one
// config-flow calls). Writebacks are asserted at the byte level against a
// hand-commented fixture omega.json5.

const assert = require('node:assert/strict');
const { describe, test, captureConsole, ownEnv } = require('@omega.js/devkit/test');
const { setPromptStreams } = require('@omega.js/devkit/prompt');
const opener = require('@omega.js/devkit/open');
const { makeStreams, DOWN_ARROW, UP_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const JSON5 = require('json5');
const { join } = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { resolveConfigValue, sortChoicesForBrand, isAuthored } = require('../../../src/lib/config-flow.js');
const { brandRun } = require('../../lib/brand-run.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');

const BRAND = { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' };

const CONFIG_SOURCE = `{
  // Fixture Brand — config-flow writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { chat: { providers: { chatsy: { enabled: true } } } }, // agent id lands here
}
`;

function makeContext({ config, options = {} } = {}) {
  const brandConfig = config || JSON5.parse(CONFIG_SOURCE);
  const brandRoot = makeBrandRoot(CONFIG_SOURCE);
  return { brandId: BRAND.id, brandRoot, brandConfig, options };
}

/** What a run hands a service in a brand of a company, whose own file says nothing of the cloud unless `cloud` is its line. */
function companyContext(companyConfig, cloud = '') {
  const { env } = companyMachine(JSON.stringify(companyConfig));
  return brandRun(makeBrandRoot(`{ brand: ${JSON.stringify(BRAND)}, company: { id: 'fixture-co' }${cloud} }\n`), env);
}

const afterEachHook = () => {
  setPromptStreams(null);
};

const CHATSY_HEADLESS_LINE = '→ Set inbound.chat.providers.chatsy.agentId in config/omega.json5, or run manage in a terminal to answer';
const CHATSY_DRY_RUN_LINE = '→ Set inbound.chat.providers.chatsy.agentId in config/omega.json5, or run manage without --dry-run to answer';

// ─── spec.present: what counts as already answered ──────────────────────────

const REGISTRARS = ['namecheap', 'squarespace'];

function registrarSpec() {
  return {
    path: 'domain.providers',
    label: 'Domain registrar',
    choices: async () => REGISTRARS,
    getName: (name) => name,
    getValue: (name) => name,
    present: (value) => Object.keys(value).length > 0,
  };
}

// ─── Selection mode ──────────────────────────────────────────────────────────

const ACCOUNTS = [
  { displayName: 'Other Org', name: 'accounts/111' },
  { displayName: 'Fixture Brand', name: 'accounts/222' },
];

function accountSpec(overrides = {}) {
  return {
    path: 'analytics.providers.google.accountId',
    label: 'Google Analytics account',
    choices: async () => ACCOUNTS,
    getName: (account) => `${account.displayName} (${account.name.replace('accounts/', '')})`,
    getValue: (account) => account.name.replace('accounts/', ''),
    ...overrides,
  };
}

describe('config-flow', () => {
  // ─── sortChoicesForBrand (pure) ──────────────────────────────────────────────
  test('config-flow: sortChoicesForBrand puts create-new first, default second, brand matches before the rest', (t) => {
    t.after(afterEachHook);
    const items = [
      { name: 'Zeta Corp', id: '1' },
      { name: 'Fixture Brand Site', id: '2' },
      { name: 'Alpha', id: '3' },
    ];
    const { choices, defaultValue } = sortChoicesForBrand(items, BRAND, {
      getName: (item) => item.name,
      getValue: (item) => item.id,
      defaultValue: '3',
      createNewLabel: 'account',
    });

    assert.deepStrictEqual(choices.map((c) => c.name), ['+ Create new account', 'Alpha', 'Fixture Brand Site', 'Zeta Corp']);
    assert.strictEqual(choices[0].value, '__CREATE_NEW__');
    assert.strictEqual(defaultValue, '3'); // select()'s cursor lands on the default item
  });

  test('config-flow: an item named as the bare address of a brand.url with a slash at its end is offered among the brand\'s own', () => {
    // The id and the name match no item, so the address alone can
    const brand = { id: 'acme', name: 'Acme', url: 'https://example.com/' };

    const { choices } = sortChoicesForBrand(['Alpha', 'example.com', 'Zeta Corp'], brand);

    assert.deepStrictEqual(choices.map(({ name }) => name), ['example.com', 'Alpha', 'Zeta Corp']);
  });

  test('config-flow: without an explicit default the cursor lands on the best real item, never create-new', (t) => {
    t.after(afterEachHook);
    const items = [{ name: 'Zeta Corp', id: '1' }, { name: 'Fixture Brand Site', id: '2' }];
    const { choices, defaultValue } = sortChoicesForBrand(items, BRAND, {
      getName: (item) => item.name,
      getValue: (item) => item.id,
      createNewLabel: 'account',
    });

    assert.strictEqual(choices[0].value, '__CREATE_NEW__'); // still listed first
    assert.strictEqual(defaultValue, '2'); // cursor on the brand match
  });

  // ─── Gates: existing value / non-TTY / dry-run ───────────────────────────────
  test('config-flow: an existing config value is returned untouched, no prompts', async (t) => {
    t.after(afterEachHook);
    setPromptStreams(makeStreams({ tty: false })); // any prompt would throw
    const context = makeContext();
    context.brandConfig.inbound.chat.providers.chatsy.agentId = 'already-set';

    const value = await resolveConfigValue(context, {
      path: 'inbound.chat.providers.chatsy.agentId',
      label: 'Chatsy chat agent',
      entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
    });

    assert.strictEqual(value, 'already-set');
    assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE); // byte-identical
  });

  test('config-flow: non-interactive returns null, writes nothing, and prints the headless line', async (t) => {
    t.after(afterEachHook);
    setPromptStreams(makeStreams({ tty: false }));
    const context = makeContext();

    const lines = captureConsole(t);
    const value = await resolveConfigValue(context, {
      path: 'inbound.chat.providers.chatsy.agentId',
      label: 'Chatsy chat agent',
      entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
    });
    const printed = stripVTControlCharacters(lines.join('\n'));

    assert.strictEqual(value, null);
    assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE);
    assert.ok(printed.includes(CHATSY_HEADLESS_LINE), `headless line missing from: ${printed}`);
  });

  test('config-flow: in a brand of a company the headless line names the file the answer would be saved in', async (t) => {
    t.after(afterEachHook);
    setPromptStreams(makeStreams({ tty: false }));
    const lines = captureConsole(t);
    const headlessLine = async (context, path) => {
      lines.length = 0;
      assert.strictEqual(await resolveConfigValue(context, { path, label: 'The answer', entry: { message: 'The answer:' } }), null);
      return stripVTControlCharacters(lines.join('\n'));
    };

    const shared = companyContext({});
    const line = await headlessLine(shared, 'cloud.billingAccount');
    assert.match(line, /→ Set cloud\.billingAccount in .+, or run manage in a terminal to answer/);
    assert.ok(line.includes(join(shared.companyRoot, 'config', 'omega.json5')), line);

    assert.ok((await headlessLine(companyContext({}), 'inbound.chat.providers.chatsy.agentId')).includes(CHATSY_HEADLESS_LINE), 'an answer of the brand\'s own');
    // A line in the brand's file wins over the company's, so the answer belongs there
    assert.match(await headlessLine(companyContext({}, ', cloud: { billingAccount: null }'), 'cloud.billingAccount'), /→ Set cloud\.billingAccount in config\/omega\.json5, or run/);
  });

  test('config-flow: dry-run returns null without prompting, even with a TTY, and names the rerun without --dry-run', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext({ options: { dryRun: true } });
      const lines = captureConsole(t);
      const value = await resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
      });
      const printed = stripVTControlCharacters(lines.join('\n'));
      assert.strictEqual(value, null);
      assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE);
      assert.ok(printed.includes(CHATSY_DRY_RUN_LINE), `dry-run line missing from: ${printed}`);
      assert.ok(!printed.includes('run manage in a terminal'), printed);
    } finally {
      tty.close();
    }
  });

  test('config-flow: present() says an empty pick is unanswered, so a terminal run prompts', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const config = JSON5.parse(CONFIG_SOURCE);
      config.domain = { providers: {} };
      const context = makeContext({ config });

      const run = resolveConfigValue(context, registrarSpec());
      await tty.answer('Set up now?', `${DOWN_ARROW}\r`); // Skip for now: the gate opening is the proof
      assert.strictEqual(await run, null);
      assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE);
    } finally {
      tty.close();
    }
  });

  test('config-flow: present() accepts a real pick, returned untouched with no prompt', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt(); // interactive: a gate here would hang
    try {
      const config = JSON5.parse(CONFIG_SOURCE);
      config.domain = { providers: { namecheap: {} } };
      const context = makeContext({ config });

      const value = await resolveConfigValue(context, registrarSpec());

      assert.deepStrictEqual(value, { namecheap: {} });
      assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE);
    } finally {
      tty.close();
    }
  });

  // ─── isAuthored: the brand's or its company's own file, never the merged view ─
  test('config-flow: isAuthored is true when the brand file holds the path, false-valued included', (t) => {
    t.after(afterEachHook);
    const brandRoot = makeBrandRoot(`{
  brand: { id: 'fixture-brand' },
  cloud: { shared: false }, // answered once
}
`);
    const context = { brandId: BRAND.id, brandRoot, brandConfig: { cloud: { shared: false } }, options: {} };

    assert.strictEqual(isAuthored(context, 'cloud.shared'), true);
  });

  test('config-flow: isAuthored is true when the company file alone holds the path, false-valued included', (t) => {
    t.after(afterEachHook);

    assert.strictEqual(isAuthored(companyContext({ cloud: { shared: false } }), 'cloud.shared'), true);
  });

  test('config-flow: isAuthored is false when only the merged config holds the path', (t) => {
    t.after(afterEachHook);
    const brandRoot = makeBrandRoot(`{
  brand: { id: 'fixture-brand' },
  cloud: { supportEmail: 'help@fixture-brand.test' },
}
`);
    // The merged view carries the schema default the file never wrote
    const context = { brandId: BRAND.id, brandRoot, brandConfig: { cloud: { shared: false } }, options: {} };

    assert.strictEqual(isAuthored(context, 'cloud.shared'), false);
    assert.strictEqual(isAuthored(context, 'domain.providers'), false); // no section at all
    assert.strictEqual(isAuthored(companyContext({ cloud: { supportEmail: 'help@fixtureco.com' } }), 'cloud.shared'), false, 'a company that says nothing of it');
  });

  // ─── Entry mode (paste-back) ─────────────────────────────────────────────────
  test('config-flow: entry flow opens the dashboard, lands the pasted id in file + memory', async (t) => {
    t.after(afterEachHook);
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const context = makeContext();
      const run = resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        instructions: ['1. Create an account', '2. Create a chat agent'],
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
        disablePath: 'inbound.chat.providers.chatsy',
      });
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Chatsy agent ID:', '  agent_123  \r');
      const value = await run;

      assert.strictEqual(value, 'agent_123'); // trimmed
      assert.deepStrictEqual(opened, ['https://chatsy.ai']);
      assert.strictEqual(context.brandConfig.inbound.chat.providers.chatsy.agentId, 'agent_123');
      const written = readConfigSource(context.brandRoot);
      assert.ok(written.includes('agentId: "agent_123"'));
      assert.ok(written.includes('// agent id lands here')); // comment survived
    } finally {
      tty.close();
    }
  });

  test('config-flow: under --yes the set-up question is not asked, and the typed value still is', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext({ options: { env: ownEnv({ OMEGA_YES: '1' }) } });
      const run = resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { message: 'Chatsy agent ID:' },
      });
      await tty.answer('Chatsy agent ID:', 'agent_123\r');

      assert.strictEqual(await run, 'agent_123');
      assert.strictEqual(tty.streams.getRendered().includes('Set up now?'), false);
    } finally {
      tty.close();
    }
  });

  test('config-flow: Skip answer returns null and writes nothing', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      const run = resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
      });
      await tty.answer('Set up now?', `${DOWN_ARROW}\r`); // Skip for now
      assert.strictEqual(await run, null);
      assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE);
    } finally {
      tty.close();
    }
  });

  // ─── Tri-state standard: false = opted out ─────────────────────────────
  test('config-flow: `false` at the path = opted out — null with no prompting, even on a TTY', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      context.brandConfig.inbound.chat.providers.chatsy.agentId = false;

      const value = await resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
      });

      assert.strictEqual(value, null);
      assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE); // untouched
    } finally {
      tty.close();
    }
  });

  test('config-flow: `false` on an ancestor section = opted out for every path under it', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      context.brandConfig.inbound.chat.providers.chatsy = false; // the section-level Disable landing shape

      const value = await resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
      });

      assert.strictEqual(value, null);
    } finally {
      tty.close();
    }
  });

  test('config-flow: Disable without an explicit disablePath writes `<path>: false`, honored on the next call', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      const spec = {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
      };

      const run = resolveConfigValue(context, spec);
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      assert.strictEqual(await run, null);

      assert.strictEqual(context.brandConfig.inbound.chat.providers.chatsy.agentId, false);
      assert.ok(readConfigSource(context.brandRoot).includes('agentId: false'));

      // Round-trip: the landed false short-circuits silently (a prompt would hang here)
      assert.strictEqual(await resolveConfigValue(context, spec), null);
    } finally {
      tty.close();
    }
  });

  test('config-flow: inline opt-out choice lands `false` and returns null', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      const run = resolveConfigValue(context, accountSpec({
        optOut: { label: 'No analytics — don\'t ask again' },
      }));
      await tty.answer('Set up now?', '\r');
      // Choices: Fixture Brand (222), Other Org (111), No analytics — cursor on the brand match
      await tty.answer('Select Google Analytics account:', `${DOWN_ARROW}${DOWN_ARROW}\r`);
      assert.strictEqual(await run, null);

      assert.strictEqual(context.brandConfig.analytics.providers.google.accountId, false);
      assert.ok(readConfigSource(context.brandRoot).includes('accountId: false'));
    } finally {
      tty.close();
    }
  });

  test('config-flow: Disable answer writes `<section>: false` and returns null', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      const run = resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        entry: { url: 'https://chatsy.ai', message: 'Chatsy agent ID:' },
        disablePath: 'inbound.chat.providers.chatsy',
      });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      assert.strictEqual(await run, null);

      assert.strictEqual(context.brandConfig.inbound.chat.providers.chatsy, false);
      const written = readConfigSource(context.brandRoot);
      assert.ok(written.includes('inbound: { chat: { providers: { chatsy: false } } }, // agent id lands here')); // value replaced, comment kept
    } finally {
      tty.close();
    }
  });

  test('config-flow: selection lands the picked value (brand match sorted to the top)', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      const run = resolveConfigValue(context, accountSpec());
      await tty.answer('Set up now?', '\r');
      // Brand match "Fixture Brand (222)" sorts first — ENTER picks it
      await tty.answer('Select Google Analytics account:', '\r');
      const value = await run;

      assert.strictEqual(value, '222');
      assert.strictEqual(context.brandConfig.analytics.providers.google.accountId, '222');
      const written = readConfigSource(context.brandRoot);
      assert.ok(written.includes('accountId: "222"')); // whole branch inserted as a block
      assert.strictEqual(JSON5.parse(written).analytics.providers.google.accountId, '222');
    } finally {
      tty.close();
    }
  });

  test('config-flow: create-new via API handler lands the created value', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    try {
      const context = makeContext();
      let handlerCalls = 0;
      const run = resolveConfigValue(context, accountSpec({
        createNew: {
          label: 'account',
          handler: async () => { handlerCalls++; return 'created-999'; },
        },
      }));
      await tty.answer('Set up now?', '\r');
      // Cursor starts on the brand match — UP wraps to "+ Create new account"
      await tty.answer('Select Google Analytics account:', `${UP_ARROW}\r`);
      const value = await run;

      assert.strictEqual(value, 'created-999');
      assert.strictEqual(handlerCalls, 1);
      assert.ok(readConfigSource(context.brandRoot).includes('accountId: "created-999"'));
    } finally {
      tty.close();
    }
  });

  test('config-flow: a create-new handler that made nothing answers null: nothing is saved, and nothing is said to be created', async (t) => {
    t.after(afterEachHook);
    const tty = openTtyPrompt();
    const lines = captureConsole(t);
    try {
      const context = makeContext();
      const run = resolveConfigValue(context, accountSpec({ createNew: { label: 'account', handler: async () => null } }));
      await tty.answer('Set up now?', '\r');
      await tty.answer('Select Google Analytics account:', `${UP_ARROW}\r`);

      assert.strictEqual(await run, null);
      assert.strictEqual(readConfigSource(context.brandRoot), CONFIG_SOURCE);
      assert.doesNotMatch(lines.join('\n'), /created/i);
    } finally {
      tty.close();
    }
  });

  test('config-flow: create-new via browser refreshes the list and lands the new pick', async (t) => {
    t.after(afterEachHook);
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const context = makeContext();
      let listCalls = 0;
      const run = resolveConfigValue(context, accountSpec({
        choices: async () => {
          listCalls++;
          return listCalls === 1 ? [ACCOUNTS[0]] : ACCOUNTS; // the new account appears on refresh
        },
        createNew: { label: 'account', url: 'https://example.com/create', refreshChoices: true },
      }));
      await tty.answer('Set up now?', '\r');
      // Cursor starts on the only real item — UP wraps to "+ Create new account"
      await tty.answer('Select Google Analytics account:', `${UP_ARROW}\r`);
      await tty.answer('Press ENTER when done...', '\r');
      // Refreshed list: brand match "Fixture Brand (222)" sorts first
      await tty.answer('Select the new account:', '\r');
      const value = await run;

      assert.strictEqual(value, '222');
      assert.strictEqual(listCalls, 2);
      assert.deepStrictEqual(opened, ['https://example.com/create']);
      assert.ok(readConfigSource(context.brandRoot).includes('accountId: "222"'));
    } finally {
      tty.close();
    }
  });
});
