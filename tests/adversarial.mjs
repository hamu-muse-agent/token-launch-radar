// Adversarial tests for lib/model.ts, built from the spec text (RULES.txt and
// input/README.md), not from the model's own assumptions: the edge cases the
// sealed snapshot happens not to contain are the ones a hidden variation
// would. Run: node tests/adversarial.mjs  (exit 1 on any failure)

import { readFileSync } from 'node:fs';
import { ageDays, boardIssue, buildBoard, farmSteps, impliedValue, isPreToken, parseSnapshot, peerMultiples, productReason } from '../lib/model.ts';

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

let seq = 0;
function proto(over = {}) {
  seq += 1;
  return {
    slug: `proto-${seq}`, name: `Proto ${seq}`, category: 'Lending',
    chains: ['Ethereum'], tvl_usd: 10_000_000, change_7d: 1.5,
    mcap_usd: null, listed_at: '2024-01-01', gecko_id: null, symbol: null,
    ...over,
  };
}
function snap(protocols, watchlist = []) {
  return { as_of: '2026-11-14', source: 'test', floor_usd: 50_000_000, protocols, watchlist };
}
/** Enough rankable filler that buildBoard clears the 100-row floor. */
function filler(n) {
  return Array.from({ length: n }, (_, i) => proto({ slug: `filler-${i}`, name: `Filler ${i}`, tvl_usd: 6_000_000 + i * 1000 }));
}

// 1. Zero TVL: implied value stays a positive whole number (the gate refuses 0).
{
  const s = snap([proto({ slug: 'zero', tvl_usd: 0 }), ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'zero');
  check('zero TVL still ranks with implied >= 1', row !== undefined && row.implied_value_usd >= 1, `implied=${row?.implied_value_usd}`);
}

// 2. Missing category: priced at the global multiple, peers = the global count.
{
  const peers = [proto({ slug: 'peer', mcap_usd: 20_000_000, gecko_id: 'peer', symbol: 'PEER' })];
  const s = snap([proto({ slug: 'nocat', category: null }), ...peers, ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'nocat');
  const stats = peerMultiples(s);
  check('null category uses the global multiple', row !== undefined && Math.abs(row.model.peer_multiple - stats.global.multiple) < 0.001 && row.model.peer_count === stats.global.peers,
    `mult=${row?.model.peer_multiple} global=${stats.global.multiple}`);
}

// 3. Missing listed_at: age is null on the row, maturity uses the 365-day stand-in.
{
  const s = snap([proto({ slug: 'noage', listed_at: null }), ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'noage');
  const expect = 0.75 + (365 / 1460) * 0.45;
  check('null listed_at -> age null, maturity from 365 days', row !== undefined && row.age_days === null && Math.abs(row.model.maturity_multiplier - expect) < 0.001,
    `age=${row?.age_days} maturity=${row?.model.maturity_multiplier} expect~${expect.toFixed(4)}`);
}

// 4. Missing change_7d: growth counts as 0, multiplier exactly 1.
{
  const s = snap([proto({ slug: 'nogrowth', change_7d: null }), ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'nogrowth');
  check('null change_7d -> growth_pct 0, multiplier 1', row !== undefined && row.model.growth_pct === 0 && row.model.growth_multiplier === 1);
}

// 5. Extreme changes clamp: +4448.47% counts as +100, -99.9% counts as -50.
{
  const s = snap([proto({ slug: 'moon', change_7d: 4448.4747 }), proto({ slug: 'crash', change_7d: -99.9 }), ...filler(120)]);
  const board = buildBoard(s);
  const moon = board.find((r) => r.slug === 'moon');
  const crash = board.find((r) => r.slug === 'crash');
  check('+4448% clamps to +100 (growth x1.6)', moon !== undefined && moon.model.growth_pct === 100 && Math.abs(moon.model.growth_multiplier - 1.6) < 1e-9, `pct=${moon?.model.growth_pct}`);
  check('-99.9% clamps to -50 (growth x0.7)', crash !== undefined && crash.model.growth_pct === -50 && Math.abs(crash.model.growth_multiplier - 0.7) < 1e-9, `pct=${crash?.model.growth_pct}`);
}

// 6. Duplicate names, different slugs: both rank; the board keys on slug.
{
  const s = snap([proto({ slug: 'dup-a', name: 'Same Name' }), proto({ slug: 'dup-b', name: 'Same Name' }), ...filler(120)]);
  const board = buildBoard(s);
  check('duplicate names both rank', board.some((r) => r.slug === 'dup-a') && board.some((r) => r.slug === 'dup-b'));
}

// 7. A category with no tokenized peers at all: priced at the global multiple.
{
  const s = snap([proto({ slug: 'novel', category: 'Brand New Category' }), ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'novel');
  const stats = peerMultiples(s);
  check('peerless category uses the global multiple', row !== undefined && Math.abs(row.model.peer_multiple - stats.global.multiple) < 0.001);
}

// 8. Peers with a zero market cap are not peers (no ratio), category falls back.
{
  const s = snap([
    proto({ slug: 'only', category: 'Thin' }),
    proto({ slug: 'zero-peer', category: 'Thin', mcap_usd: 0, gecko_id: 'zp', symbol: 'ZP' }),
    ...filler(120),
  ]);
  const stats = peerMultiples(s);
  check('mcap 0 is not a peer', !stats.byCategory.has('Thin') || stats.byCategory.get('Thin').peers === 0);
}

// 9. Monster TVL: implied value never passes the gate's 1e14 cap.
{
  const big = proto({ slug: 'monster', tvl_usd: 90_000_000_000_000 });
  const rich = proto({ slug: 'rich-peer', category: 'Lending', mcap_usd: 360_000_000_000_000, tvl_usd: 90_000_000_000_000, gecko_id: 'rp', symbol: 'RP' });
  const s = snap([big, rich, ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'monster');
  check('monster TVL clamps implied at 1e14', row !== undefined && row.implied_value_usd <= 100_000_000_000_000 && row.implied_value_usd > 0, `implied=${row?.implied_value_usd}`);
}

// 10. A watchlist slug the protocols list does not carry: the board self-check
//     refuses (coverage cannot be faked), naming the miss.
{
  const s = snap(filler(120), ['ghost-slug']);
  const issue = boardIssue(buildBoard(s), s);
  check('missing watchlist slug is refused by boardIssue', issue !== null && issue.includes('ghost-slug'), issue ?? 'no issue');
}

// 11. Too few rankable protocols: refused, not padded with invented rows.
{
  const s = snap(filler(50));
  const issue = boardIssue(buildBoard(s), s);
  check('a 50-row universe is refused, not padded', issue !== null && issue.includes('50'), issue ?? 'no issue');
}

// 12. No chains: farm steps stay in shape and use the neutral chain phrase.
{
  const p = proto({ chains: [] });
  const steps = farmSteps(p, 100).map((s2) => `${s2.text} Cost: ${s2.cost}. Time: ${s2.time}.`);
  check('empty chains -> steps in shape, neutral chain', steps.every((t) => t.trim().length >= 20 && t.trim().length <= 600) && steps.some((t) => t.includes('its main chain')));
}

// 13. Determinism: the same snapshot builds the identical board twice.
{
  const s = snap([proto({ slug: 'a' }), proto({ slug: 'b', change_7d: null, listed_at: null }), ...filler(120)]);
  check('buildBoard is deterministic', eq(buildBoard(s), buildBoard(s)));
}

// 14. The product and token-record exclusions, from the rules' own examples.
{
  check('a versioned pool is a product', productReason(proto({ name: 'Some Pool V2' })) !== null);
  check('a wrapped name is a product', productReason(proto({ name: 'Wrapped Ether' })) !== null);
  check('an exchange-prefixed name is a product', productReason(proto({ name: 'Binance Staked SOL' })) !== null);
  check('a Bridge category record is a product', productReason(proto({ category: 'Bridge' })) !== null);
  check('a symbol with no market cap still records a token', !isPreToken(proto({ symbol: 'AAVE' })));
  const s = snap([
    proto({ slug: 'pool-v2', name: 'Some Pool V2' }),
    proto({ slug: 'sym-only', symbol: 'AAVE' }),
    proto({ slug: 'plain' }),
    ...filler(120),
  ]);
  const board = buildBoard(s);
  check('excluded records never reach the board',
    !board.some((r) => r.slug === 'pool-v2') && !board.some((r) => r.slug === 'sym-only') && board.some((r) => r.slug === 'plain'));
}

// 15. Log-space shrinkage: one peer at the winsor cap (x4) with a market median
//     of x0.2 must land far below the linear shrink (which would give ~x1.15).
{
  const peers = [
    proto({ slug: 'rich', category: 'Solo', mcap_usd: 40_000_000, tvl_usd: 10_000_000, gecko_id: 'r', symbol: 'R' }),
    ...Array.from({ length: 9 }, (_, i) => proto({ slug: `mid-${i}`, category: 'Other', mcap_usd: 2_000_000, tvl_usd: 10_000_000, gecko_id: `m${i}`, symbol: 'M' })),
  ];
  const s = snap(peers);
  const stats = peerMultiples(s);
  const solo = stats.byCategory.get('Solo');
  const expect = Math.exp((Math.log(4) + 3 * Math.log(0.2)) / 4);
  check('one rich peer shrinks in log space', solo !== undefined && Math.abs(solo.multiple - expect) < 1e-9 && solo.multiple < 0.6,
    `multiple=${solo?.multiple.toFixed(4)} expect=${expect.toFixed(4)}`);
}

// 16. Every real-snapshot rankable protocol gets six in-shape farm steps, and
//     every category in the snapshot produces a non-default action somewhere.
{
  const real = parseSnapshot(readFileSync(new URL('../..//kit/token-radar-01-kit/input/snapshot.json', import.meta.url), 'utf8'));
  const board = buildBoard(real);
  let bad = 0;
  for (const r of board) for (const s2 of r.farm_steps) { const t = s2.trim().length; if (t < 20 || t > 600) bad++; }
  check('real snapshot: all farm steps in shape', bad === 0 && board.every((r) => r.farm_steps.length === 6), `${board.length} rows, ${bad} bad steps`);
  check('real snapshot: board covers the watchlist', real.watchlist.every((w) => board.some((r) => r.slug === w)));
}

// 17. A non-ASCII name: steps stay within the character limits as JS counts them.
{
  const p = proto({ name: 'Café ☕ Protocol with a rather long name' });
  const steps = farmSteps(p, null).map((s2) => `${s2.text} Cost: ${s2.cost}. Time: ${s2.time}.`);
  check('non-ASCII name keeps steps in shape', steps.every((t) => t.trim().length >= 20 && t.trim().length <= 600));
}

// 18. Age edges: listed the day of the snapshot (0), listed after it (clamped 0),
//     and an unparseable date (null).
{
  check('age on the day is 0', ageDays('2026-11-14', '2026-11-14') === 0);
  check('age after as_of clamps to 0', ageDays('2026-11-14', '2027-01-01') === 0);
  check('age of a bad date is null', ageDays('2026-11-14', 'not-a-date') === null);
}

// 19. impliedValue agrees with the page's recompute formula on random-ish rows.
{
  const s = snap([proto({ slug: 'x', change_7d: 33.3333, listed_at: '2023-06-30', tvl_usd: 12_345_678 }), ...filler(120)]);
  const row = buildBoard(s).find((r) => r.slug === 'x');
  const v = impliedValue(s.protocols[0], s.as_of, peerMultiples(s));
  check('impliedValue is the board row value', row !== undefined && row.implied_value_usd === v.implied);
}

console.log(failures === 0 ? '\nALL ADVERSARIAL TESTS PASS' : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
