// The build joins every source file into one private function (src/page.html), so all top-level names share
// one scope. These checks keep that scope safe while code moves between files:
// - a name declared at the top level of two files silently replaces the first (the later include wins);
// - a worker job (runArchiveJob) runs only the helpers it lists, serialised with toString(), so a helper that
//   reaches for another top-level name fails inside the worker and the app quietly falls back to the main thread.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { site } = require('./app.cjs');

const src = path.join(site, 'src');
const files = readdirSync(src, { recursive: true }).filter(f => f.endsWith('.js')).map(f => path.join(src, f));
const text = new Map(files.map(f => [f, readFileSync(f, 'utf8').replace(/\r\n/g, '\n')]));   // checkouts may use CRLF
const rel = f => path.relative(src, f).split(path.sep).join('/');

// Top-level declarations are indented two spaces inside the page's private function.
function topLevelNames(source) {
  const names = new Set();
  for (const line of source.split('\n')) {
    let m = line.match(/^  (?:async )?function\s+([A-Za-z_$][\w$]*)/);
    if (m) names.add(m[1]);
    m = line.match(/^  (?:var|let|const)\s+(.*)$/);
    if (!m) continue;
    let depth = 0, part = '';
    const parts = [];
    for (const ch of m[1].slice(0, 2000)) {   // data files hold one huge table on this line
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth--;
      if (ch === ',' && depth === 0) { parts.push(part); part = ''; } else part += ch;
    }
    parts.push(part);
    for (const p of parts) { const n = p.trim().match(/^([A-Za-z_$][\w$]*)\s*(?:=|;|$)/); if (n) names.add(n[1]); }
  }
  return names;
}
const declaredIn = new Map();
for (const [f, source] of text) for (const n of topLevelNames(source)) (declaredIn.get(n) || declaredIn.set(n, []).get(n)).push(rel(f));

test('scope: every top-level name is declared in one source file only', () => {
  const twice = [...declaredIn].filter(([, where]) => where.length > 1).map(([n, where]) => n + ' (' + where.join(', ') + ')');
  assert.deepEqual(twice, []);
});

// The text of a top-level function: from "  function name(" to its closing "  }" (or the same line).
function functionSource(name) {
  for (const source of text.values()) {
    const lines = source.split('\n');
    const start = lines.findIndex(l => new RegExp('^  (?:async )?function ' + name.replace(/\$/g, '\\$') + '\\(').test(l));
    if (start < 0) continue;
    const opens = (lines[start].match(/\{/g) || []).length, closes = (lines[start].match(/\}/g) || []).length;
    if (opens && opens === closes) return lines[start];
    const end = lines.findIndex((l, i) => i > start && l === '  }');
    return lines.slice(start, end + 1).join('\n');
  }
  return null;
}
const stripped = s => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ')
  .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, "''");

test('scope: worker jobs ship every app helper they use', () => {
  const jobs = [];
  for (const [f, source] of text) {
    for (const m of source.matchAll(/runArchiveJob\(\[([^\]]*)\],\s*([A-Za-z_$][\w$]*)/g)) {
      jobs.push({ at: rel(f), helpers: m[1].split(',').map(s => s.trim()).filter(Boolean), job: m[2] });
    }
  }
  assert.ok(jobs.length >= 3, 'found the worker jobs: ' + jobs.map(j => j.job).join(', '));
  const missing = [];
  for (const { at, helpers, job } of jobs) {
    const shipped = [...helpers, job, 'archiveJobMessage'];
    const bodies = shipped.map(n => { const s = functionSource(n); assert.ok(s, 'source of ' + n); return stripped(s); }).join('\n');
    const local = new Set(shipped);
    for (const m of bodies.matchAll(/\b(?:var|let|const|function)\s+([A-Za-z_$][\w$]*)/g)) local.add(m[1]);
    for (const m of bodies.matchAll(/,\s*([A-Za-z_$][\w$]*)\s*=(?!=)/g)) local.add(m[1]);   // var a = 1, b = 2
    for (const m of bodies.matchAll(/function\s*[\w$]*\s*\(([^)]*)\)/g)) m[1].split(',').forEach(p => local.add(p.trim()));
    for (const m of bodies.matchAll(/\bself\.([A-Za-z_$][\w$]*)\s*=/g)) local.add(m[1]);
    // every other identifier, skipping property names (a.b) and object keys ({ b: … })
    for (const m of bodies.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$]|\s*:(?!:))/g)) {
      const n = m[1];
      if (declaredIn.has(n) && !local.has(n)) missing.push(at + ' ' + job + ' uses ' + n);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});
