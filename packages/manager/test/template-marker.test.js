/**
 * The template takeover rule: onboard never overwrites a file a person wrote,
 * except a file that carries the template marker, which it replaces with the
 * generated one. The generated files carry no marker, so a rerun changes nothing.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { TEMPLATE_COMMENT, carriesTemplateMarker } = require('../src/lib/template-marker.js');
const { buildScaffoldPlan, applyScaffoldPlan } = require('../src/lib/scaffold.js');
const { TEMPLATE_PACKAGE, TEMPLATE_README, stageTemplate } = require('./lib/brand-template.js');

const MANAGER_VERSION = require('../package.json').version;

const ANSWERS = {
  id: 'acme',
  name: 'Acme',
  url: 'https://acme.test',
  email: 'hi@acme.test',
  targets: [{ name: 'web', type: 'web' }],
};

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'omega-template-marker-'));
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');

describe('template-marker', () => {
  // ─── The marker ──────────────────────────────────────────────────────────────
  test('#1023 marker: the README marker is the hidden comment <!-- omega:template -->', () => {
    expect(TEMPLATE_COMMENT).toBe('<!-- omega:template -->');
  });

  test('#1023 marker: a package.json carries it as "omega": { "template": true }, and a hand-written one does not', () => {
    expect(carriesTemplateMarker('package.json', JSON.stringify(TEMPLATE_PACKAGE, null, 2))).toBe(true);
    expect(carriesTemplateMarker('package.json', JSON.stringify({ name: 'mine', private: true }))).toBe(false);
  });

  test('#1023 marker: a README carries it only as its first line', () => {
    expect(carriesTemplateMarker('README.md', TEMPLATE_README)).toBe(true);
    expect(carriesTemplateMarker('README.md', '# My brand\n\nWritten by hand.\n')).toBe(false);
    expect(carriesTemplateMarker('README.md', '# My brand\n\n<!-- omega:template -->\n')).toBe(false);
  });

  // ─── The takeover ────────────────────────────────────────────────────────────
  test('#1023 case 1: a package.json carrying the marker is replaced by the generated one', () => {
    const root = stageTemplate(tempDir());

    const result = applyScaffoldPlan(root, buildScaffoldPlan(ANSWERS));

    expect(result.replaced.includes('package.json'), `package.json is reported replaced: ${JSON.stringify(result.replaced)}`).toBeTruthy();
    expect(!result.kept.includes('package.json')).toBeTruthy();
    const pkg = JSON.parse(read(root, 'package.json'));
    expect(pkg.name).toBe('acme');
    expect(pkg.workspaces).toStrictEqual(['targets/*']);
    expect(pkg.devDependencies).toStrictEqual({ '@omega.js/manager': MANAGER_VERSION });
    expect(pkg.scripts.start).toBe('omega dev');
    expect(!('omega' in pkg), 'the generated package.json carries no marker').toBeTruthy();
  });

  test('#1023 case 2: a README whose first line is the marker is replaced by the brand\'s README', () => {
    const root = stageTemplate(tempDir());

    const result = applyScaffoldPlan(root, buildScaffoldPlan(ANSWERS));

    expect(result.replaced.includes('README.md'), `README.md is reported replaced: ${JSON.stringify(result.replaced)}`).toBeTruthy();
    const readme = read(root, 'README.md');
    expect(readme.startsWith('# Acme'), `the brand's own README: ${readme.slice(0, 80)}`).toBeTruthy();
    expect(!readme.includes('<!-- omega:template -->')).toBeTruthy();
  });

  test('#1023 case 3: a hand-written package.json and README are kept byte for byte', () => {
    const root = tempDir();
    const pkg = '{\n  "name": "hand-written",\n  "private": true\n}\n';
    const readme = '# Hand written\n\nMine.\n';
    fs.writeFileSync(path.join(root, 'package.json'), pkg);
    fs.writeFileSync(path.join(root, 'README.md'), readme);

    const result = applyScaffoldPlan(root, buildScaffoldPlan(ANSWERS));

    expect(result.replaced).toStrictEqual([]);
    expect(result.kept.includes('package.json')).toBeTruthy();
    expect(result.kept.includes('README.md')).toBeTruthy();
    expect(read(root, 'package.json')).toBe(pkg);
    expect(read(root, 'README.md')).toBe(readme);
  });

  test('#1023 case 4: a second run on the generated brand replaces nothing and creates nothing', () => {
    const root = stageTemplate(tempDir());
    applyScaffoldPlan(root, buildScaffoldPlan(ANSWERS));
    const before = [read(root, 'package.json'), read(root, 'README.md')];

    const rerun = applyScaffoldPlan(root, buildScaffoldPlan(ANSWERS));

    expect(rerun.replaced).toStrictEqual([]);
    expect(rerun.created).toStrictEqual([]);
    expect([read(root, 'package.json'), read(root, 'README.md')]).toStrictEqual(before);
  });
});
