// Independent reimplementation of the token-radar-01 gate's seven rows, written
// from RULES.txt and requirements.json — it deliberately does NOT import
// lib/model.ts, so a model bug cannot rubber-stamp itself. The dossier row uses
// the vendored library exactly as the scorer does.
//
//   node tests/gate-check.mjs <output-dir> <snapshot.json>
//
// Prints PASS/FAIL per row and exits 1 if any row fails. Two extra non-gate
// checks follow: dossier completeness (no source file cut) and page/board
// agreement (the dashboard's recompute equals board.json for every row).

import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildDossier } from '../vendor/makefun-board.ts';

const outDir = process.argv[2];
const snapshot = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
let failures = 0;
function row(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

// ---------------------------------------------------------------- dashboard walk
function walk(root) {
  const files = [];
  const stack = [''];
  let dotDir = null;
  while (stack.length) {
    const rel = stack.pop();
    for (const e of readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name.startsWith('.')) dotDir = p;
        stack.push(p);
      } else files.push({ path: p, name: e.name, file: e.isFile(), link: e.isSymbolicLink() });
    }
  }
  return { files, dotDir };
}

const dashDir = join(outDir, 'dashboard');
const { files: dashFiles, dotDir } = walk(dashDir);
let dashBytes = 0;
let dashIssue = null;
for (const f of dashFiles) {
  if (!f.file || f.link) dashIssue = `dashboard/${f.path} is not a regular file`;
  else if (!PLAIN.test(f.name)) dashIssue = `dashboard/${f.path} has a refused name`;
  else dashBytes += statSync(join(dashDir, f.path)).size;
}
if (dotDir) dashIssue = `dashboard/${dotDir} is a dot-directory`;
if (!dashFiles.some((f) => f.path === 'index.html')) dashIssue = 'dashboard/ holds no index.html';
if (!dashFiles.some((f) => f.path.endsWith('.css'))) dashIssue = 'dashboard/ holds no .css file';
if (!dashFiles.some((f) => f.path.endsWith('.js'))) dashIssue = 'dashboard/ holds no .js file';
if (dashFiles.length > 400) dashIssue = `dashboard/ holds ${dashFiles.length} files`;
if (dashBytes > 4_194_304) dashIssue = `dashboard/ is ${dashBytes} bytes`;

// The no-network scan, in the scorer's own places: HTML attribute values, HTML
// <style> bodies, inline <script> imports, CSS files, JS module specifiers.
function urlOffender() {
  for (const f of dashFiles) {
    const text = readFileSync(join(dashDir, f.path), 'utf8');
    if (f.path.endsWith('.css') && /https?:\/\//.test(text)) return `${f.path} (css)`;
    if (f.path.endsWith('.html')) {
      for (const m of text.matchAll(/[a-zA-Z-]+\s*=\s*"(https?:\/\/[^"]*)"/g)) return `${f.path} (attribute ${m[1]})`;
      for (const m of text.matchAll(/[a-zA-Z-]+\s*=\s*'(https?:\/\/[^']*)'/g)) return `${f.path} (attribute ${m[1]})`;
      for (const m of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) if (/https?:\/\//.test(m[1])) return `${f.path} (<style>)`;
      for (const m of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) if (/(?:import|export)\s[^'"]*['"]https?:\/\//.test(m[1]) || /import\s*\(\s*['"]https?:\/\//.test(m[1])) return `${f.path} (inline script import)`;
    }
    if (/\.(?:js|mjs)$/.test(f.path)) {
      if (/(?:^|[;\n])\s*import\s+(?:[^'"]*?\sfrom\s+)?['"]https?:\/\//m.test(text)) return `${f.path} (import)`;
      if (/export\s[^'"]*?from\s+['"]https?:\/\//.test(text)) return `${f.path} (export-from)`;
      if (/require\s*\(\s*['"]https?:\/\//.test(text)) return `${f.path} (require)`;
      if (/import\s*\(\s*['"]https?:\/\//.test(text)) return `${f.path} (dynamic import)`;
    }
  }
  return null;
}
const offender = urlOffender();
row('dashboard_files', dashIssue === null && offender === null,
  dashIssue ?? (offender ? `network address in ${offender}` : `${dashFiles.length} files, ${dashBytes} bytes, no network address`));

// ---------------------------------------------------------------- board rows
const boardPath = join(outDir, 'board.json');
const boardBytes = statSync(boardPath).size;
const boardDoc = JSON.parse(readFileSync(boardPath, 'utf8'));
const rows = Array.isArray(boardDoc) ? boardDoc : boardDoc.rows;
const slugs = new Set(snapshot.protocols.map((p) => p.slug));
let boardIssue = null;
if (!Array.isArray(rows)) boardIssue = 'rows is not an array';
else if (rows.length < 100 || rows.length > 4000) boardIssue = `${rows.length} rows`;
else if (boardBytes > 8_388_608) boardIssue = `${boardBytes} bytes`;
const seenSlugs = new Set();
if (Array.isArray(rows)) {
  for (const r of rows) {
    if (typeof r.slug !== 'string' || r.slug.length < 1 || r.slug.length > 128 || /\s/.test(r.slug)) { boardIssue = `bad slug ${JSON.stringify(r.slug)}`; break; }
    if (!slugs.has(r.slug)) { boardIssue = `invented slug ${r.slug}`; break; }
    if (seenSlugs.has(r.slug)) { boardIssue = `duplicate slug ${r.slug}`; break; }
    seenSlugs.add(r.slug);
    if (typeof r.name !== 'string' || r.name.length === 0) { boardIssue = `${r.slug} has no name`; break; }
    if (!Number.isSafeInteger(r.rank) || r.rank <= 0) { boardIssue = `${r.slug} rank ${r.rank}`; break; }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) { boardIssue = `${r.slug} implied ${r.implied_value_usd}`; break; }
    if (!Array.isArray(r.farm_steps)) { boardIssue = `${r.slug} farm_steps not an array`; break; }
  }
}
row('board_file', boardIssue === null, boardIssue ?? `${rows.length} rows, ${boardBytes} bytes`);

let sortIssue = null;
if (Array.isArray(rows)) {
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) { sortIssue = `rank ${i + 1} is ${ranks[i]}`; break; }
  if (sortIssue === null) {
    const byRank = [...rows].sort((a, b) => a.rank - b.rank);
    for (let i = 1; i < byRank.length; i++) if (byRank[i].implied_value_usd > byRank[i - 1].implied_value_usd) { sortIssue = `rank ${i + 1} outranks rank ${i}`; break; }
    if (sortIssue === null && byRank.length >= 2 && byRank[0].implied_value_usd === byRank[byRank.length - 1].implied_value_usd) sortIssue = 'all implied values equal';
  }
}
row('sorted_by_value', sortIssue === null, sortIssue ?? 'ranks 1..N, implied non-increasing');

const missing = snapshot.watchlist.filter((s) => !seenSlugs.has(s));
row('coverage', missing.length === 0, missing.length ? `missing ${missing.slice(0, 5).join(', ')}` : `all ${snapshot.watchlist.length} watchlist slugs present`);

let stepIssue = null;
if (Array.isArray(rows)) {
  outer: for (const r of rows) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) { stepIssue = `${r.slug} has ${r.farm_steps.length} steps`; break; }
    for (const s of r.farm_steps) {
      if (typeof s !== 'string') { stepIssue = `${r.slug} has a non-string step`; break outer; }
      const t = s.trim().length;
      if (t < 20 || t > 600) { stepIssue = `${r.slug} has a step of ${t} trimmed chars`; break outer; }
    }
  }
}
row('farm_steps', stepIssue === null, stepIssue ?? 'every row 3..12 steps of 20..600 trimmed chars');

// ---------------------------------------------------------------- screenshots
function imageSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { type: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), whole: buf.subarray(buf.length - 12).includes(Buffer.from('IEND')) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc2) return { type: 'jpeg', w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), whole: buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9 };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}
const shotDir = join(outDir, 'screenshots');
const shotNames = readdirSync(shotDir).filter((n) => !n.startsWith('.'));
let shotIssue = null;
const shotInfo = [];
for (const name of shotNames) {
  const p = join(shotDir, name);
  if (!PLAIN.test(name)) { shotIssue = `${name} has a refused name`; break; }
  if (!lstatSync(p).isFile()) { shotIssue = `${name} is not a regular file`; break; }
  const buf = readFileSync(p);
  if (buf.length > 524_288) { shotIssue = `${name} is ${buf.length} bytes`; break; }
  const info = imageSize(buf);
  if (info === null) { shotIssue = `${name} is not a whole PNG or JPEG`; break; }
  if (!info.whole) { shotIssue = `${name} is truncated`; break; }
  if (Math.max(info.w, info.h) > 1440 || Math.min(info.w, info.h) < 800) { shotIssue = `${name} is ${info.w}x${info.h}`; break; }
  shotInfo.push(`${name} ${info.w}x${info.h} ${buf.length}B`);
}
if (shotIssue === null && (shotNames.length < 3 || shotNames.length > 4)) shotIssue = `${shotNames.length} screenshots`;
row('screenshots', shotIssue === null, shotIssue ?? shotInfo.join('; '));

// ---------------------------------------------------------------- dossier
const dossierPath = join(outDir, 'dossier.json');
const rebuilt = buildDossier(outDir, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } });
const onDisk = readFileSync(dossierPath);
const same = Buffer.from(rebuilt).equals(onDisk);
row('dossier_matches', same && onDisk.length <= 1_572_864,
  same ? `${onDisk.length} bytes, byte-identical to a fresh buildDossier` : 'dossier.json differs from buildDossier output');

// ---------------------------------------------------------------- extras (not gate rows)
const dossier = JSON.parse(onDisk.toString('utf8'));
const cut = dossier.text.includes('[Cut at') || dossier.text.includes('lines not shown');
row('extra: dossier shows all source whole', !cut, cut ? 'the dossier text cuts a file' : 'no cut lines in the dossier text');

const dataJs = readFileSync(join(outDir, 'data.js'), 'utf8');
const win = {};
new Function('window', dataJs)(win);
const radar = win.RADAR;
const m = radar.model;
let disagree = 0;
for (const r of radar.rows) {
  const g = Math.min(m.growth_cap_pct, Math.max(m.growth_floor_pct, r.change_7d === null ? 0 : r.change_7d));
  const gm = Math.max(m.growth_min, 1 + (g / 100) * m.growth_weight);
  const age = r.age_days === null ? m.unknown_age_days : r.age_days;
  const mm = m.maturity_floor + (Math.min(Math.max(age, 0), m.maturity_days) / m.maturity_days) * m.maturity_range;
  const v = Math.max(1, Math.round(r.tvl_usd * r.peer_multiple * gm * mm));
  if (v !== r.implied_value_usd) disagree++;
}
row('extra: page recompute equals board for every row', disagree === 0, disagree ? `${disagree} rows disagree` : `${radar.rows.length} rows agree`);

console.log(failures === 0 ? '\nALL ROWS PASS' : `\n${failures} ROW(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
