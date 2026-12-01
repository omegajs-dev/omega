/**
 * Test: live-lane suites address the lane THIS run booted (pure logic)
 *
 * The mcp and verts suites hardcoded `http://localhost:5002`. A lane that
 * bumps off the classic ports (a second brand's emulator, or the corpus lane
 * booting beside a running dev stack) still answers on its own hosting port —
 * so all 24 of those tests left the lane and hit whatever held 5002, which on
 * a dev machine is a LIVE stack
 * ([#511](https://github.com/Omega-JS-Stack/omega/issues/511)).
 *
 * The lane's resolved port lives in one place: the test context's
 * `config.apiUrl`, built from the same port map (`.temp/ports.json` →
 * `firebase.json` → classic) the runner's own http client uses. This is a
 * static tripwire — a literal lane port in a suite is the bug returning.
 *
 * Run: npx omega test backend:helpers/lane-url
 */
const fs = require('fs');
const path = require('path');
const { stripComments } = require('../../dist/vendor/devkit/load-forms.js');
const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');

// A call of the global fetch: never a method (`client.fetch(`) or a longer name (`prefetch(`)
const FETCH_CALL = /(?<![\w$.])fetch\s*\(/;
const LANE_URL = /(?<![\w$])config\.apiUrl\b/;
// A server the suite listens on itself, on a port the OS picks
const OWN_SERVER = /\.listen\(\s*(?:0\s*[,)]|\{[^}]*\bport\s*:\s*0\b)/;

/**
 * Source with each string literal's text blanked, offsets kept; a template's `${...}` stays code.
 * @param {string} code - Source with its comments already stripped.
 * @returns {string} The code alone.
 */
function blankStrings(code) {
  const out = code.split('');
  let i = 0;

  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };

  while (i < code.length) {
    const quote = code[i];

    if (quote === "'" || quote === '"') {
      let end = i + 1;
      while (end < code.length && code[end] !== quote && code[end] !== '\n') end += code[end] === '\\' ? 2 : 1;
      blank(i + 1, end);
      i = end + 1;
    } else if (quote === '`') {
      let k = i + 1;
      while (k < code.length && code[k] !== '`') {
        if (code[k] === '\\') {
          blank(k, k + 2);
          k += 2;
        } else if (code[k] === '$' && code[k + 1] === '{') {
          let depth = 1;
          k += 2;
          while (k < code.length && depth > 0) {
            if (code[k] === '{') depth += 1;
            if (code[k] === '}') depth -= 1;
            k += 1;
          }
        } else {
          blank(k, k + 1);
          k += 1;
        }
      }
      i = k + 1;
    } else {
      i += 1;
    }
  }

  return out.join('');
}

/**
 * Whether a live-lane suite fetches a server it cannot follow: its code calls
 * fetch, and neither reads `config.apiUrl` nor starts its own server on port 0.
 * @param {string} source - The suite's source.
 * @returns {boolean} True when the guard names the suite.
 */
function fetchesOffTheLane(source) {
  const code = blankStrings(stripComments(source));

  return FETCH_CALL.test(code) && !LANE_URL.test(code) && !OWN_SERVER.test(code);
}

// Suites that talk to the RUNNING emulator over raw fetch (the http client
// already carries apiUrl for everything else)
const LIVE_LANE_DIRS = ['mcp', path.join('routes', 'verts')];

// Every port the emulator stack allocates, plus the bumped neighbours a
// relocated lane lands on — none of them may be named by a suite
const LANE_PORTS = [4050, 4051, 5001, 5002, 5003, 5004, 8080, 8081, 9000, 9099, 9100, 9199];

const TEST_DIR = path.join(__dirname, '..');

function suiteFiles() {
  const files = [];

  for (const dir of LIVE_LANE_DIRS) {
    const full = path.join(TEST_DIR, dir);

    for (const name of fs.readdirSync(full)) {
      if (name.endsWith('.test.js')) {
        files.push({ relative: path.join(dir, name), source: fs.readFileSync(path.join(full, name), 'utf8') });
      }
    }
  }

  return files;
}

module.exports = defineCases({
  description: 'live-lane suites address the lane they booted',
  type: 'group',

  tests: [
    {
      name: 'no-suite-hardcodes-a-lane-port',
      async run({ expect }) {
        const files = suiteFiles();
        expect(files.length > 5, `live-lane suites found (${files.length} files)`).toBe(true);

        for (const { relative, source } of files) {
          for (const port of LANE_PORTS) {
            const literal = new RegExp(`(?:localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}\\b`);

            expect(literal.test(source), `${relative} hardcodes lane port ${port} — resolve it from config.apiUrl instead`).toBe(false);
          }
        }
      },
    },

    {
      name: 'a-fetch-only-in-a-comment-a-string-or-another-name-is-not-a-fetch',
      async run({ expect }) {
        const sources = [
          '// fetch(url) once hit the classic port\nconst n = 1;\n',
          '/* fetch(url) */\nconst n = 1;\n',
          "const why = 'never fetch(url) here';\n",
          'const label = `fetch(${name})`;\n',
          'await prefetch(url);\n',
          'await client.fetch(url);\n',
        ];

        for (const source of sources) {
          expect(fetchesOffTheLane(source), source).toBe(false);
        }
      },
    },

    {
      name: 'a-fetch-that-reads-the-lane-url-passes',
      async run({ expect }) {
        expect(fetchesOffTheLane('async run({ config }) {\n  await fetch(`${config.apiUrl}/omega/mcp`);\n}\n')).toBe(false);
      },
    },

    {
      name: 'a-fetch-against-a-server-the-suite-started-on-port-0-passes',
      async run({ expect }) {
        const source = [
          "const server = app.listen(0, '127.0.0.1');",
          'const response = await fetch(`http://127.0.0.1:${server.address().port}/thing`);',
          '',
        ].join('\n');

        expect(fetchesOffTheLane(source)).toBe(false);
      },
    },

    {
      name: 'a-fetch-that-does-neither-is-named',
      async run({ expect }) {
        expect(fetchesOffTheLane("await fetch('http://example.test/x');\n"), 'a fetch with no lane url and no own server').toBe(true);
        expect(fetchesOffTheLane("// reads config.apiUrl\nawait fetch(url);\nconst s = 'app.listen(0)';\n"), 'the lane url or a listen in a comment or a string is not code').toBe(true);
      },
    },

    {
      name: 'every-fetching-suite-resolves-its-url-from-the-lane-config',
      async run({ expect }) {
        const named = suiteFiles().filter(({ source }) => fetchesOffTheLane(source)).map(({ relative }) => relative);

        expect(named, `these suites fetch without reading config.apiUrl or starting their own server, so they cannot follow a bumped lane:\n${named.join('\n')}`).toEqual([]);
      },
    },

    {
      name: 'the-runner-hands-every-test-the-lane-url',
      async run({ expect, config }) {
        expect(config.apiUrl, 'context config carries apiUrl').toBeTruthy();
        expect(new URL(config.apiUrl).port, 'apiUrl names the hosting port THIS lane resolved').toBe(String(config.emulatorPorts.hosting));
      },
    },
  ],
});
