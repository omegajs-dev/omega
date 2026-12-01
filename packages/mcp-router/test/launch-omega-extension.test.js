/**
 * launch-omega-extension tests. The upstream is only as portable as this
 * resolution, and since [#927](https://github.com/Omega-JS-Stack/omega/issues/927)
 * there is only one thing to resolve: the server file this package ships
 * beside the launcher. It used to be hunted down inside an installed
 * `@omega.js/manager`, which never publishes the tree it lived in.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { SERVER, resolveServerPath, main } = require('../src/launch-omega-extension.js');

/**
 * Capture everything written to stderr while running a function.
 *
 * @param {Function} run - The body to run
 * @returns {string} What was written
 */
function captureStderr(run) {
  const chunks = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try {
    run();
  } finally {
    process.stderr.write = write;
  }
  return chunks.join('');
}

describe('launch-omega-extension', () => {
  test('the server is the file this package ships beside the launcher', () => {
    const resolved = resolveServerPath();
    expect(resolved.error, resolved.error).toBe(undefined);
    expect(resolved.server).toBe(SERVER);
    expect(resolved.server).toMatch(/mcp-router[/\\]servers[/\\]omega-extension[/\\]index\.js$/);
    expect(fs.existsSync(resolved.server), 'the shipped server is not on disk').toBe(true);
  });

  test('the shipped server imports nothing but this package own dependencies', () => {
    // The whole point of the move: the upstream starts with no manager, no brand
    // and no NODE_PATH, so every bare import must resolve from the server itself.
    const source = fs.readFileSync(SERVER, 'utf8');
    const bare = [...source.matchAll(/require\('([^.][^']*)'\)/g)].map((match) => match[1]);
    expect(bare.length > 0, 'no imports found: the scan is broken, not the server').toBeTruthy();
    for (const request of bare) {
      expect(() => require.resolve(request, { paths: [path.dirname(SERVER)] }), `${request} does not resolve for the shipped server`).not.toThrow();
    }
  });

  test('a broken install fails loudly, naming the file this package ships', () => {
    const resolved = resolveServerPath({ exists: () => false });
    expect(resolved.error).toMatch(/servers[/\\]omega-extension[/\\]index\.js is missing/);
    expect(resolved.error).toMatch(/@omega\.js\/mcp-router ships/);
  });

  test('main runs the shipped server on this node and forwards its exit code', () => {
    const calls = [];
    const exits = [];
    main({
      exists: () => true,
      execPath: '/usr/bin/node',
      exit: (code) => exits.push(code),
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return { on: (event, handler) => { if (event === 'exit') handler(0, null); } };
      },
    });
    expect(calls.length).toBe(1);
    expect(calls[0].command).toBe('/usr/bin/node');
    expect(calls[0].args).toStrictEqual([SERVER]);
    expect(calls[0].options.stdio).toBe('inherit');
    // No env override at all: a NODE_PATH used to carry this package's
    // node_modules to a server that sat in someone else's tree.
    expect(calls[0].options.env).toBe(undefined);
    expect(exits).toStrictEqual([0]);
  });

  test('a missing server exits 1 without spawning', () => {
    const exits = [];
    const said = captureStderr(() => {
      main({
        exists: () => false,
        exit: (code) => exits.push(code),
        spawn: () => expect.fail('must not spawn when the server is missing'),
      });
    });
    expect(exits).toStrictEqual([1]);
    expect(said).toMatch(/omega-extension/);
  });
});
