/**
 * The web runtime's log tag (`core/js/libs/logger.js`): the one runtime factory
 * bound to web's own name. The tag's shape and the five methods are the
 * factory's own suite, in config.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { createLogger } = require('../../core/js/libs/logger.js');

// Capture one console[method] call; returns its raw args.
function capture(method, fn) {
  const original = console[method];
  let captured = null;
  console[method] = (...args) => { captured = args; };
  try {
    fn();
  } finally {
    console[method] = original;
  }
  return captured;
}

/**
 * The BUILD-TIME half of the same contract (`@omega.js/devkit/logger`): a CLI
 * command constructs `new Logger('<verb>')` and the devkit derives the package
 * segment from the constructing file, so the line renders
 * `[HH:MM:SS] [@omega.js/web:<verb>]`. Naming the package (or `omega:`) in the
 * module argument doubles the tag.
 */
const fs = require('fs');
const path = require('path');
const Logger = require('../../dist/vendor/devkit/logger.js');
const { WEB } = require('../lib/web-target.js');

const SRC_DIR = path.join(WEB, 'dist');

// Strip chalk's escapes so the assertion reads the tag itself.
function plain(value) {
  return String(value).replace(new RegExp('\\u001B\\[[0-9;]*m', 'g'), '');
}

// Every JS file under dist/, recursively.
function sourceFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourceFiles(full));
    } else if (entry.name.endsWith('.js')) {
      found.push(full);
    }
  }
  return found;
}

describe('logger', () => {
  test('logger: prefixes exactly [@omega.js/web:<module>] with no timestamp', () => {
    const args = capture('log', () => createLogger('auth').log('policy:', { required: true }));
    assert.strictEqual(args[0], '[@omega.js/web:auth]');
    assert.strictEqual(args[1], 'policy:');
    assert.deepStrictEqual(args[2], { required: true });
  });

  test('logger: a build-time Logger renders [HH:MM:SS] [@omega.js/web:<module>]', () => {
    const args = capture('log', () => new Logger('build').log('starting'));
    assert.match(plain(args[0]), /^\[\d{2}:\d{2}:\d{2}\] \[@omega\.js\/web:build\]$/);
    assert.strictEqual(plain(args[1]), 'starting');
  });

  test('logger: no src file prefixes its module segment with the package or omega:', () => {
    const offenders = [];
    for (const file of sourceFiles(SRC_DIR)) {
      for (const match of fs.readFileSync(file, 'utf8').matchAll(/new Logger\(\s*(['"`])([^'"`]*)\1/g)) {
        const module = match[2];
        if (module.startsWith('omega:') || module.startsWith('@omega.js/') || module.startsWith('web:')) {
          offenders.push(`${path.relative(SRC_DIR, file)}: new Logger('${module}')`);
        }
      }
    }
    assert.deepStrictEqual(offenders, [], `doubled tags:\n${offenders.join('\n')}`);
  });
});
