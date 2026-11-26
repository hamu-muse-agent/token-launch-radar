// Token Launch Radar — the model. One sealed snapshot in, one ranked board out.
//
// The board ranks every protocol that records no token yet and is not a wrapped,
// staked or bridged product of a token that already trades. Its implied value is
// a peer-multiple valuation built only from the snapshot's own figures:
//
//   multiple(category)  the market's own price of a TVL dollar in that category:
//                       the median market-cap / TVL of the tokenized protocols
//                       in the same snapshot and category, each winsorized to
//                       [0.02, 4], then shrunk toward the all-category median
//                       in log space (weight 3 against the peer count), the
//                       natural scale for a ratio: one rich peer in a thin
//                       category moves its multiple a little, not past the
//                       whole market's.
//   implied             = tvl_usd x multiple(category) x growth x maturity
//   growth              = 1 + clamp(change_7d, -50, 100) / 100 x 0.6, floored
//                         at 0.55 (a +4448% week in the snapshot is an outlier,
//                         not a valuation; an unreported change counts as 0)
//   maturity            = 0.75 + 0.45 x min(age_days, 1460) / 1460, where
//                         age_days is how long the protocol has run with no
//                         token (listed_at to the snapshot's as_of; an
//                         unreported listing day counts as 365 days)
//
// No protocol name is ever special-cased: one function scores every row, and
// the dashboard recomputes each row from the same inputs so the page and
// board.json visibly agree.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, stated on the dashboard so a reader can re-derive every row. */
export interface ModelConstants {
  multiple_floor: number;
  multiple_cap: number;
  shrink_weight: number;
  growth_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  growth_min: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  multiple_floor: 0.02,
  multiple_cap: 4,
  shrink_weight: 3,
  growth_weight: 0.6,
  growth_floor_pct: -50,
  growth_cap_pct: 100,
  growth_min: 0.55,
  maturity_floor: 0.75,
  maturity_range: 0.45,
  maturity_days: 1460,
  unknown_age_days: 365,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'peer-1';

/** How many live-token protocols the dashboard's Live view carries, by market cap. */
export const LIVE_ROWS = 36;

/** How many set-aside products the dashboard's Products view carries, by TVL. */
export const ASIDE_ROWS = 24;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * The categories the house's watchlist rule names as wrapped, staked or bridged
 * products of another protocol, plus exchanges: a product of a token that
 * already trades is not a launch still to come.
 */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking in a name, any case. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** The exchange names the watchlist rule refuses at the start of a name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Why a pre-token protocol is a product of a traded token, or null when it is a launch candidate. */
export function productReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return `${p.category} product`;
  if (PRODUCT_WORD.test(p.name)) return 'wrapped or staked product by name';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange product by name';
  if (VERSIONED.test(p.name)) return 'a versioned pool of another protocol';
  return null;
}

/** Whether the board may rank a protocol: it records no token and is not a product of one that trades. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && productReason(p) === null;
}

// ---------------------------------------------------------------- peer multiples

/** The peer evidence behind one category's multiple. */
export interface PeerStats {
  /** The multiple the model uses for the category, after winsorizing and shrinkage. */
  multiple: number;
  /** How many tokenized protocols in the category carry both a market cap and a TVL. */
  peers: number;
  /** The category's own median before shrinkage, or null when it has no peers. */
  raw_median: number | null;
}

/** The median of a non-empty list, sorted here so the result never depends on input order. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Every category's multiple, from the tokenized protocols of this snapshot:
 * market cap over TVL, winsorized, the category median shrunk toward the
 * all-category median in log space by (peers) : (peers + shrink_weight).
 * Every ratio is positive after winsorizing, so the logs are always defined.
 */
export function peerMultiples(snapshot: Snapshot, model: ModelConstants = MODEL): { byCategory: Map<string, PeerStats>; global: PeerStats } {
  const clampMult = (x: number): number => Math.min(model.multiple_cap, Math.max(model.multiple_floor, x));
  const groups = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = clampMult(p.mcap_usd / p.tvl_usd);
    all.push(ratio);
    if (p.category !== null) {
      const g = groups.get(p.category);
      if (g === undefined) groups.set(p.category, [ratio]);
      else g.push(ratio);
    }
  }
  const globalMedian = all.length > 0 ? median(all) : 1;
  const global: PeerStats = { multiple: globalMedian, peers: all.length, raw_median: all.length > 0 ? globalMedian : null };
  const byCategory = new Map<string, PeerStats>();
  for (const [category, ratios] of groups) {
    const raw = median(ratios);
    const n = ratios.length;
    const shrunk = Math.exp((n * Math.log(raw) + model.shrink_weight * Math.log(globalMedian)) / (n + model.shrink_weight));
    byCategory.set(category, { multiple: shrunk, peers: n, raw_median: raw });
  }
  return { byCategory, global };
}

/** The multiple one protocol is valued with: its category's, or the market's when the category has no peers. */
export function multipleFor(p: SnapshotProtocol, peers: { byCategory: Map<string, PeerStats>; global: PeerStats }): PeerStats {
  if (p.category !== null) {
    const stats = peers.byCategory.get(p.category);
    if (stats !== undefined) return stats;
  }
  return peers.global;
}

// ---------------------------------------------------------------- implied value

/** The model's reading of one protocol: its implied value and every factor that made it. */
export interface Valuation {
  implied: number;
  multiple: number;
  peers: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  age: number | null;
}

/** One protocol's implied value under `model`, from the snapshot's figures alone. */
export function impliedValue(p: SnapshotProtocol, asOf: string, peers: { byCategory: Map<string, PeerStats>; global: PeerStats }, model: ModelConstants = MODEL): Valuation {
  const stats = multipleFor(p, peers);
  // The multiple is rounded to 4 places before it prices a row, so the figure the
  // dashboard prints for a row is the very figure its implied value came from:
  // a reader who multiplies the printed inputs back gets board.json's number.
  const multiple = round4(stats.multiple);
  const age = ageDays(asOf, p.listed_at);
  const growthPct = Math.min(model.growth_cap_pct, Math.max(model.growth_floor_pct, finite(p.change_7d, 0)));
  const growthMult = Math.max(model.growth_min, 1 + (growthPct / 100) * model.growth_weight);
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  // Clamped to the gate's own implied-value cap, so no input can push a row
  // past it; the sealed snapshot's largest row sits far below the cap.
  const implied = Math.min(100_000_000_000_000, Math.max(1, Math.round(p.tvl_usd * multiple * growthMult * maturityMult)));
  return { implied, multiple, peers: stats.peers, growthPct, growthMult, maturityMult, age };
}

// ---------------------------------------------------------------- farm plans

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** What one transaction costs on a chain, in the words a farmer budgets with. */
function gasFor(chain: string): string {
  if (chain === 'Solana') return 'about $0.05 of SOL in fees';
  if (chain === 'Bitcoin') return 'about $2 of BTC in network fees';
  if (chain === 'Tron') return 'about $1 of TRX in fees';
  return `about $1 to $4 of gas on ${chain}`;
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 250_000_000) return 100;
  if (p.tvl_usd >= 50_000_000) return 75;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core farming action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const name = p.name;
  const exact: Record<string, string> = {
    Dexs: `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and make two small swaps through it.`,
    Lending: `Supply $${capital} of USDC to ${name} on ${chain} as lending collateral and keep the supply open.`,
    'Uncollateralized Lending': `Deposit $${capital} of USDC into an open ${name} pool on ${chain} and keep the deposit in place.`,
    Yield: `Deposit $${capital} of USDC into a ${name} yield vault on ${chain} and keep the vault shares.`,
    'Yield Aggregator': `Deposit $${capital} of USDC into a ${name} vault on ${chain} and let the vault keep the position working.`,
    'Leveraged Farming': `Open a small leveraged farm in ${name} on ${chain} with $${capital} of your own capital and no more than 2x leverage.`,
    Farm: `Stake $${capital} of liquidity into a ${name} farm on ${chain} and keep it staked.`,
    'Liquidity Manager': `Deposit $${capital} of USDC into a managed ${name} position on ${chain} and keep it in range.`,
    CDP: `Deposit $${capital} of collateral into ${name} on ${chain} and mint a small amount of its stablecoin against it.`,
    'CDP Manager': `Deposit $${capital} of collateral through ${name} on ${chain} and open one small CDP position.`,
    'Cross Chain Bridge': `Bridge $${capital} of USDC from Ethereum to ${chain} through ${name} and use the bridged funds in one app there.`,
    Derivatives: `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`,
    'Interest Rate Derivatives': `Deposit $${capital} of USDC on ${name} and open one small interest-rate position.`,
    Options: `Deposit $${capital} of USDC on ${name} and buy one small, short-dated option position.`,
    'Options Vault': `Deposit $${capital} of USDC into a ${name} options vault on ${chain} and keep the shares through one epoch.`,
    Insurance: `Buy $${capital} of protocol cover from ${name} on ${chain} and keep the policy active.`,
    'Prediction Market': `Fund $${capital} on ${name} and place one position in a market you can settle.`,
    RWA: `Mint or buy $${capital} of ${name}'s yield asset on ${chain} and hold it in the farming wallet.`,
    Indexes: `Buy $${capital} of a ${name} index basket on ${chain} and hold the basket token.`,
    Launchpad: `Register the farming wallet with ${name} and complete one launch's allocation steps on ${chain}.`,
    'NFT Marketplace': `List one item for sale on ${name} and complete one small trade through it on ${chain}.`,
    'OTC Marketplace': `Complete one small trade through ${name}'s desk on ${chain} and keep the trade record.`,
    Payments: `Route one real payment of about $${capital} through ${name} from the farming wallet.`,
    'Crypto Card Issuer': `Order the ${name} card if your region is served, and make one purchase of about $${capital} with it.`,
    Privacy: `Make one shielded transfer of about $${capital} through ${name} on ${chain} and keep the receipt private.`,
    Synthetics: `Deposit $${capital} of collateral into ${name} on ${chain} and mint a small synthetic position.`,
    'Stablecoin Issuer': `Mint $${capital} of ${name}'s stablecoin against collateral on ${chain} and hold it.`,
    'Algo-Stables': `Mint $${capital} of ${name}'s stable asset on ${chain} and hold it in the farming wallet.`,
    'Dual-Token Stablecoin': `Mint $${capital} of ${name}'s stablecoin on ${chain} and hold both sides of the position it creates.`,
    'Stablecoin Wrapper': `Wrap $${capital} of the underlying stablecoin through ${name} on ${chain} and hold the wrapped asset.`,
    Chain: `Bridge $${capital} of USDC to ${name}'s chain and use it in one app that runs there.`,
    'AI Agents': `Run one paid agent task through ${name} with about $${capital} of credit and keep the task record.`,
    'Decentralized AI': `Run one inference or training job through ${name} with about $${capital} of credit.`,
    'Risk Curators': `Deposit $${capital} of USDC into a vault curated through ${name} on ${chain} and keep the shares.`,
    'Onchain Capital Allocator': `Deposit $${capital} of USDC into a ${name} allocation vault on ${chain} and keep the shares.`,
    'Collateral Management': `Deposit $${capital} of collateral into ${name} on ${chain} and keep the managed position open.`,
    'Collateral Markets': `Supply $${capital} of collateral to a ${name} market on ${chain} and keep the position open.`,
    'Staking Pool': `Stake $${capital} of the chain's staking asset in a ${name} pool on ${chain} and keep the receipt.`,
    Restaking: `Restake $${capital} of a staking asset through ${name} on ${chain} and keep the restaking receipt.`,
    'Basis Trading': `Deposit $${capital} of USDC into ${name}'s basis vault on ${chain} and keep the shares.`,
    'Reserve Currency': `Bond or stake $${capital} through ${name} on ${chain} and keep the position through one epoch.`,
    'Anchor BTC': `Deposit $${capital} of BTC value into ${name} on ${chain} and keep the position open.`,
    'Decentralized BTC': `Deposit $${capital} of BTC value through ${name} and keep the position open.`,
    'Token Locker': `Lock a small token position through ${name} on ${chain} and keep the lock receipt.`,
    'Governance Incentives': `Stake $${capital} in ${name}'s incentive program on ${chain} and vote in one governance round.`,
    DOR: `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open through one cycle.`,
    CeDeFi: `Deposit $${capital} of USDC into a ${name} earn product and keep the position open.`,
  };
  if (p.category !== null && exact[p.category] !== undefined) return exact[p.category]!;
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('swap')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('yield') || c.includes('farm')) return `Deposit $${capital} of USDC into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('stak') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('option')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('insur')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  if (c.includes('predict')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The second, different qualifying action a week later, by category family. */
function secondActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Borrow a small amount against the position on ${name}, hold it two days, then repay it in full.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) return `Add a small amount to the ${name} position and make one swap inside the app.`;
  if (c.includes('bridge')) return `Bridge a small amount back through ${name} so the wallet shows traffic in both directions.`;
  if (c.includes('stak') || c.includes('restak')) return `Claim any staking rewards on ${name} and restake them into the same position.`;
  if (c.includes('derivative') || c.includes('option') || c.includes('perpetual')) return `Close the first hedge on ${name} and open a fresh small one at the current price.`;
  if (c.includes('governance') || c.includes('launchpad')) return `Vote in one ${name} governance round or join the next launch's registration list.`;
  return `Repeat the core action on ${name} with a small amount so the wallet shows a second, separate week of use.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time,
 * derived from the protocol's own record (category, chains, TVL, age) —
 * never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.max(2, Math.round(hold / 7));
  const gas = gasFor(chain);
  const multi = p.chains.length > 1 ? ` It also runs on ${p.chains[1]}, so the same wallet can farm it there later.` : '';
  return [
    {
      text: `Set up a fresh wallet for ${p.name} that holds only the funds you plan to farm, and keep its seed phrase offline.${multi}`,
      cost: 'under $3 for the first funding transaction',
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and ${gas}`,
      time: '15 minutes to set up',
    },
    {
      text: secondActionFor(p, chain),
      cost: gas,
      time: '10 minutes, one week after the first action',
    },
    {
      text: `Keep the position open for at least ${hold} days and make one qualifying action every week, so the wallet appears in about ${weeks} weekly snapshots.`,
      cost: `about $2 of gas a week, with the $${capital} staying in the position`,
      time: `${hold} days in total`,
    },
    {
      text: `Open ${p.name}'s own points or rewards page, link the farming wallet and record your points balance; claim only from a link the protocol itself publishes.`,
      cost: 'nothing to check, and never pay anyone to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates, the amounts and every transaction hash in a farm log, and re-check the position before you withdraw anything.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

// ---------------------------------------------------------------- the board

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    peer_count: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's view of one board row: everything the page renders, farm plan included. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  peer_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the page shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  symbol: string | null;
}

/** A pre-token record set aside: a wrapped, staked or bridged product of a token that already trades. */
export interface AsideRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  reason: string;
}

/** Everything the dashboard needs: the board, the live set, the set-aside set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  global_peers: number;
  protocols_size: number;
  watchlist_size: number;
  board_size: number;
  live_size: number;
  aside_size: number;
  rows: RadarRow[];
  live: LiveRow[];
  aside: AsideRow[];
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const peers = peerMultiples(snapshot, model);
  const watch = new Set(snapshot.watchlist);
  const scored = snapshot.protocols
    .filter(isRankable)
    .map((p) => ({ p, v: impliedValue(p, snapshot.as_of, peers, model) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || bySlugAsc(a.p.slug, b.p.slug));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    watchlist: watch.has(s.p.slug),
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      peer_multiple: round4(s.v.multiple),
      peer_count: s.v.peers,
      growth_pct: s.v.growthPct,
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlugAsc(a.slug, b.slug))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      symbol: p.symbol,
    }));
}

/** The pre-token products set aside, by TVL, each with the rule that set it aside. */
export function asideRows(snapshot: Snapshot): AsideRow[] {
  return snapshot.protocols
    .filter((p) => isPreToken(p) && productReason(p) !== null)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugAsc(a.slug, b.slug))
    .slice(0, ASIDE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      reason: productReason(p)!,
    }));
}

/** A board row's form for data.js: the same numbers and the same farm plan board.json carries. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    watchlist: row.watchlist,
    implied_value_usd: row.implied_value_usd,
    peer_multiple: row.model.peer_multiple,
    peer_count: row.model.peer_count,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const peers = peerMultiples(snapshot, model);
  const live = liveRows(snapshot);
  const aside = asideRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(peers.global.multiple),
    global_peers: peers.global.peers,
    protocols_size: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    live_size: snapshot.protocols.filter((p) => !isPreToken(p)).length,
    aside_size: snapshot.protocols.filter((p) => isPreToken(p) && productReason(p) !== null).length,
    rows: board.map(radarRow),
    live,
    aside,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/**
 * Why a board is not one the gate will take, or null: row count, slugs the
 * snapshot knows, watchlist coverage, ranks, value order, one shared implied
 * value, farm-step shape and the implied-value cap.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100 to 4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const r of board) {
    if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
    if (seen.has(r.slug)) return `${r.slug} appears twice`;
    seen.add(r.slug);
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has no name`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} trimmed characters`;
    }
  }
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `rank ${i + 1} outranks rank ${i} on implied value`;
  }
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
