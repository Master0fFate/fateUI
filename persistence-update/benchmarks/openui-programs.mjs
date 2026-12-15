// Node 24, frozen dependencies and the v3.0.0-beta commit in the local clone.
// Run from a trusted checkout. The benchmark imports both versions of the parser.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../../', import.meta.url);
const baseline = '36bda2d1a6c632e48a9a9ee212b591fccc45e466';
const directory = 'src/renderer/features/chat/intelligent-ui/';
const prompt = 'src/shared/intelligentUiPrompt.ts';
const current = file => readFileSync(new URL(file, root), 'utf8');
const previous = file => execFileSync('git', ['show', baseline + ':' + file], { cwd: root, encoding: 'utf8' });
const sha256 = source => createHash('sha256').update(source).digest('hex');
const captures = (source, pattern) => Array.from(source.matchAll(pattern), match => match[1]);
const examples = source => captures(source, /^```openui\n([\s\S]*?)\n```$/gmu);

function loadModule(source) {
  // Data URLs cannot resolve bare package names. Both versions use the same pinned core.
  const core = JSON.stringify(import.meta.resolve('@fate-ui/openui/core'));
  const js = stripTypeScriptTypes(source).replace("'@fate-ui/openui/core'", core);
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}

const documentation = current('docs/intelligent-answers.md');
const components = captures(documentation.split('## Component reference')[1], /^([A-Z]\w+)\(/gmu);
const functions = captures(current(directory + 'functions.ts'), /\bdefine\('([A-Za-z]+)'/gu);
assert(components.includes('Input') && components.length > 20 && functions.includes('Format'));

const beforeSource = previous(directory + 'safety.ts');
const afterSource = current(directory + 'safety.ts');
const before = await loadModule(beforeSource);
const after = await loadModule(afterSource);
const original = await loadModule(previous(prompt));
const updated = await loadModule(current(prompt));
const recipes = [...new Set([
  ...examples(original.INTELLIGENT_UI_PROMPT),
  ...examples(original.COMPACT_UI_PROMPT),
  ...examples(updated.COMPACT_UI_PROMPT),
  ...examples(documentation),
])];
const prefixes = recipes.flatMap(text => Array.from({ length: Math.floor(text.length / 9) }, (_, i) => text.slice(0, (i + 1) * 9)));
assert.deepEqual([recipes.length, prefixes.length], [12, 216], 'The corpus has changed. Revisit the baseline before comparing.');
const data = Array.from({ length: 128 }, (_, i) => ['Project ' + i, i, 1 + i % 8, 'branch ' + i]);
const table = 'root = Col([Table(["Name","Builds","Workers","Branch"],data)])\ndata = ' + JSON.stringify(data);

function originalStep(text, streaming) {
  const issue = before.programIssue(text, components, functions, streaming);
  return { issue, response: issue ? '' : before.normalizeProgram(text) };
}

function currentStep(text, streaming) {
  return after.prepareProgram(text, components, functions, streaming);
}

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
let outputLength = 0;
function measure(prepare, inputs, repetitions, streaming) {
  const start = performance.now();
  const stamp = process.cpuUsage();
  for (let i = 0; i < repetitions; i++) {
    for (const text of inputs) outputLength += prepare(text, streaming).response.length;
  }
  const cpu = process.cpuUsage(stamp);
  const calls = inputs.length * repetitions;
  return {
    cpuUsPerCall: (cpu.user + cpu.system) / calls,
    wallUsPerCall: (performance.now() - start) * 1000 / calls,
  };
}

function compare(name, inputs, reps, streaming) {
  for (const text of inputs) {
    const expected = originalStep(text, streaming);
    assert.deepEqual(currentStep(text, streaming), expected, text.slice(0, 75));
    assert.equal(expected.issue, null);
  }
  const samples = [];
  const a = () => measure(originalStep, inputs, reps, streaming);
  const b = () => measure(currentStep, inputs, reps, streaming);
  for (let i = 0; i < 15; i++) {
    const pair = i % 2 === 0 ? { before: a(), after: b() } : { after: b(), before: a() };
    if (i >= 4) samples.push(pair);
  }
  const summary = {};
  for (const metric of ['cpuUsPerCall', 'wallUsPerCall']) {
    const ratios = samples.map(pair => pair.after[metric] / pair.before[metric]);
    summary[metric] = {
      before: median(samples.map(pair => pair.before[metric])),
      after: median(samples.map(pair => pair.after[metric])),
      medianPercentChange: 100 * (median(ratios) - 1),
      pairsFaster: ratios.filter(value => value < 1).length,
    };
  }
  return { name, inputs: inputs.length, rejected: 0, streaming, reps, summary, samples };
}

const cases = [
  compare('recipes', recipes, 28, false),
  compare('streaming prefixes', prefixes, 2, true),
  compare('128 row table', [table], 24, false),
];
assert(outputLength > 0);
console.log(JSON.stringify({
  baseline, beforeSourceSha256: sha256(beforeSource), afterSourceSha256: sha256(afterSource),
  runtime: process.version, platform: process.platform, arch: process.arch, cases,
}, null, 2));
