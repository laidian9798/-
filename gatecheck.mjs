// Independent gate check for token-radar-01 (mirrors RULES.txt §The gate).
// Usage: node gatecheck.mjs <outputDir> <snapshotPath>
// Exit 0 = all seven gates pass; prints one line per gate.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [outDir, snapPath] = process.argv.slice(2);
const fail = (gate, detail) => { console.log(`FAIL ${gate}: ${detail}`); process.exitCode = 1; };
const pass = (gate, detail) => console.log(`PASS ${gate}: ${detail}`);

const snap = JSON.parse(readFileSync(snapPath, 'utf8'));
const snapSlugs = new Set(snap.protocols.map((p) => p.slug));
const watchlist = snap.watchlist;

// --- dashboard_files ---
{
  const dir = join(outDir, 'dashboard');
  const files = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { if (e.name.startsWith('.')) fail('dashboard_files', 'dot directory ' + e.name); walk(p); } else files.push(p); } };
  walk(dir);
  const rel = files.map((f) => f.slice(dir.length + 1));
  const badName = rel.find((n) => !/^[A-Za-z0-9._-]{1,128}$/.test(n) || n.startsWith('.') || n.startsWith('-'));
  const totalBytes = files.reduce((n, f) => n + statSync(f).size, 0);
  const hasHtml = rel.some((n) => n === 'index.html');
  const hasCss = rel.some((n) => n.endsWith('.css'));
  const hasJs = rel.some((n) => n.endsWith('.js'));
  const httpFile = files.find((f) => {
    const t = readFileSync(f, 'utf8');
    if (/\.(css|js)$/.test(f)) return /https?:\/\//.test(t);
    if (f.endsWith('.html')) return /<[^>]+(?:href|src)\s*=\s*["']https?:\/\//.test(t) || /<style[^>]*>[^<]*https?:\/\//.test(t);
    return false;
  });
  if (files.length > 400 || totalBytes > 4 * 1024 * 1024) fail('dashboard_files', 'too many files/bytes');
  else if (badName) fail('dashboard_files', 'bad name ' + badName);
  else if (!hasHtml || !hasCss || !hasJs) fail('dashboard_files', 'missing index.html/css/js');
  else if (httpFile) fail('dashboard_files', 'http(s) in ' + httpFile);
  else pass('dashboard_files', `${files.length} files, ${totalBytes} bytes, index.html + css + js, no http(s)`);
}

// --- board_file ---
let rows;
{
  const raw = readFileSync(join(outDir, 'board.json'), 'utf8');
  const parsed = JSON.parse(raw);
  rows = Array.isArray(parsed) ? parsed : parsed.rows;
  const bytes = Buffer.byteLength(raw);
  if (!Array.isArray(rows) || rows.length < 100 || rows.length > 4000) fail('board_file', `rows=${rows?.length}`);
  else if (bytes > 8 * 1024 * 1024) fail('board_file', 'over 8 MiB');
  else {
    const seen = new Set();
    const bad = rows.find((r) =>
      typeof r.slug !== 'string' || r.slug.length < 1 || r.slug.length > 128 || /\s/.test(r.slug) ||
      !snapSlugs.has(r.slug) || seen.has(r.slug) ||
      typeof r.name !== 'string' || !r.name.length ||
      !Number.isInteger(r.rank) || r.rank <= 0 ||
      !Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000 ||
      !Array.isArray(r.farm_steps) || (seen.add(r.slug), false));
    if (bad) fail('board_file', 'bad row: ' + JSON.stringify(bad).slice(0, 200));
    else pass('board_file', `${rows.length} rows, ${bytes} bytes, all slugs in snapshot, unique`);
  }
}

// --- sorted_by_value ---
{
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  const ranksOk = ranks.every((v, i) => v === i + 1);
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  const nonRising = byRank.every((r, i) => i === 0 || r.implied_value_usd <= byRank[i - 1].implied_value_usd);
  const allSame = new Set(rows.map((r) => r.implied_value_usd)).size === 1;
  if (!ranksOk) fail('sorted_by_value', 'ranks not exactly 1..N');
  else if (!nonRising) fail('sorted_by_value', 'implied value rises with rank');
  else if (allSame) fail('sorted_by_value', 'all implied values equal');
  else pass('sorted_by_value', `ranks 1..${rows.length}, implied strictly non-increasing, top $${byRank[0].implied_value_usd.toLocaleString()}`);
}

// --- coverage ---
{
  const have = new Set(rows.map((r) => r.slug));
  const missing = watchlist.filter((s) => !have.has(s));
  if (missing.length) fail('coverage', 'missing watchlist: ' + missing.join(','));
  else pass('coverage', `all ${watchlist.length} watchlist slugs covered`);
}

// --- farm_steps ---
{
  const bad = rows.find((r) => !Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12 ||
    r.farm_steps.some((s) => typeof s !== 'string' || s.trim().length < 20 || s.trim().length > 600));
  if (bad) fail('farm_steps', 'bad steps for ' + bad.slug);
  else {
    const lens = rows.flatMap((r) => r.farm_steps.map((s) => s.trim().length));
    pass('farm_steps', `${rows.length} rows x ${rows[0].farm_steps.length} steps, lengths ${Math.min(...lens)}-${Math.max(...lens)} chars`);
  }
}

// --- screenshots ---
{
  const dir = join(outDir, 'screenshots');
  const names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  const bad = [];
  for (const n of names) {
    const buf = readFileSync(join(dir, n));
    const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    let dims = null;
    if (isPng) dims = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    if (buf.length > 512 * 1024) bad.push(n + ' over 512 KiB');
    if (!isPng && !isJpeg) bad.push(n + ' not PNG/JPEG');
    if (dims) {
      const [w, h] = dims;
      if (Math.max(w, h) > 1440 || Math.min(w, h) < 800) bad.push(`${n} dims ${w}x${h}`);
    }
  }
  if (names.length < 3 || names.length > 4) fail('screenshots', `count=${names.length}`);
  else if (bad.length) fail('screenshots', bad.join('; '));
  else {
    const sizes = names.map((n) => `${n} ${(statSync(join(dir, n)).size / 1024).toFixed(0)} KiB`).join(', ');
    pass('screenshots', `${names.length} images: ${sizes}`);
  }
}

// --- dossier_matches (recompute exactly like the gate: only text_max_bytes) ---
{
  const { buildDossier } = await import('./vendor/makefun-board.ts');
  const expect = buildDossier(outDir, { text_max_bytes: 65536 });
  const actual = readFileSync(join(outDir, 'dossier.json'));
  if (actual.length > 1.5 * 1024 * 1024) fail('dossier_matches', 'dossier over 1.5 MiB');
  else if (!Buffer.from(expect).equals(actual)) fail('dossier_matches', `dossier.json differs from buildDossier({text_max_bytes:65536}) recomputation (${actual.length} vs ${expect.length} bytes)`);
  else pass('dossier_matches', `byte-identical to gate recomputation, ${actual.length} bytes`);
}
console.log(process.exitCode ? 'GATE CHECK: FAILED' : 'GATE CHECK: ALL 7 PASS');
