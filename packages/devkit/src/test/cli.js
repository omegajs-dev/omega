/**
 * The runner's entry for a package no framework owns (a library, `scripts/`, the root lanes):
 * `node packages/devkit/src/test/cli.js [targets] [--root=test] [--log=logs/test.log] [--filter=] [--layer=] [--lane=] [--extended] [--reporter=pretty|json] [--isolation=none|process]`
 */

const fs = require('fs');
const path = require('path');

const { parseArgv } = require('../argv.js');
const { createRunner, exitCodeFor } = require('./runner.js');
const { exitFlushed, guardEarlyExit } = require('./exit.js');

function flag(args, name) {
  return typeof args[name] === 'string' ? args[name] : undefined;
}

function packageName(dir) {
  const manifest = path.join(dir, 'package.json');
  return fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).name : path.basename(dir);
}

/**
 * Run the suites under the cwd's test root once.
 * @param {string[]} argv - The arguments after the script.
 * @returns {Promise<number>} The exit code.
 */
async function main(argv) {
  const args = parseArgv(argv, { booleans: ['extended'] });
  const cwd = process.cwd();

  const runner = createRunner({
    framework: 'node',
    title: `${packageName(cwd)} tests`,
    projectRoot: cwd,
    roots: [{ source: 'project', dir: path.resolve(cwd, flag(args, 'root') || 'test') }],
    log: path.resolve(cwd, flag(args, 'log') || path.join('logs', 'test.log')),
    isolation: args.isolation,
  });

  const results = await runner.run({
    targets: args._.map(String),
    filter: flag(args, 'filter'),
    layer: flag(args, 'layer'),
    lane: flag(args, 'lane'),
    extended: args.extended === true,
    reporter: flag(args, 'reporter') || 'pretty',
  });

  return exitCodeFor(results);
}

if (require.main === module) {
  // A case that ends the process (process.exit) before the report is written never passes.
  guardEarlyExit();
  main(process.argv.slice(2)).then(exitFlushed, (e) => {
    console.error(e && e.stack ? e.stack : e);
    exitFlushed(1);
  });
}

module.exports = { main };
