// Token Launch Radar — make.fun bounty token-radar-01
//
// Builds, from a single frozen DefiLlama snapshot (input/snapshot.json),
// a ranked board of pre-token protocols (board.json), a static dashboard
// (dashboard/ + data.js) and a dossier (dossier.json) for judging.
//
// Model (all inputs come from the snapshot itself — no hardcoded names):
//   implied_value = TVL x category multiple x growth factor x maturity x breadth
//   - category multiple: median mcap/TVL of live-token protocols in the same
//     category, winsorized to [0.01, 5] (one 400x outlier exists in the
//     snapshot), then shrunk toward the global median with a prior weight of 8
//     so thin categories (n=1-2) stay near the global prior instead of
//     inheriting a single noisy comp, clamped to [0.05, 1.5].
//   - growth factor: 1 + clamp(change_7d, -50, +100)/100 * 0.35.
//   - maturity: 0.75 + 0.25 * min(ageDays, 1460)/1460 (unknown age: 0.85).
//   - breadth: 1 + 0.04 * min(chains - 1, 4).
// Board = every farmable pre-token protocol: no live token, name not versioned,
// not a wrapped/staked/bridged product, not a CEX or liquid-staking product.
// That set (198 protocols in the 2026-11-14 snapshot) contains the full
// 40-protocol watchlist. Live-token protocols (416) and the other 144
// token-less protocols are reported as set-aside, not ranked.
//
// Runtime: Node 22.18+, standard library only, no network.
//   node main.ts --input input/snapshot.json   (writes to $MAKEFUN_OUTPUT_DIR or ./out)
//   In the grader's container the program runs bare as `node main.ts`: it reads
//   the sealed snapshot from /input/snapshot.json and writes to /output (the
//   only writable directory; the repository itself is read-only there). So the
//   defaults are the grader's paths: input /input, output /output, unless
//   --input / --output / $MAKEFUN_OUTPUT_DIR say otherwise. A local ./input
//   is used only when /input/snapshot.json is absent (local runs without a
//   mounted /input), and ./out only when /output is absent.
import { mkdirSync, readFileSync, writeFileSync, cpSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------- config ----------
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const CATEGORY_MULTIPLE_MIN = 0.05;
const CATEGORY_MULTIPLE_MAX = 1.5;
const AS_OF_FALLBACK = '2026-11-14';

// ---------- small utils ----------
function median(nums) {
  if (!nums.length) return null;
  const a = [...nums].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
function ageDays(listedAt, asOf) {
  if (listedAt == null) return null;
  const ms = Date.parse(asOf) - Date.parse(listedAt) * 1000;
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 86400000);
}
function fmtUsd(n) {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}
function isTokenless(p) {
  return p.gecko_id == null && p.symbol == null && p.mcap_usd == null;
}
function exclusionReason(p) {
  if (!isTokenless(p)) return 'has live token';
  if (VERSION_TAIL.test(p.name)) return 'versioned name';
  if (EXCLUDED_CATEGORIES.has(p.category ?? '')) return `excluded category: ${p.category}`;
  if (WRAPPED_WORD.test(p.name)) return 'wrapped/staked product';
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'exchange product';
  return null;
}
function isFarmable(p) { return exclusionReason(p) === null; }

// ---------- value model ----------
function buildCategoryMultiples(protocols) {
  const byCat = new Map();
  const all = [];
  for (const p of protocols) {
    if (isTokenless(p)) continue;
    if (typeof p.mcap_usd !== 'number' || typeof p.tvl_usd !== 'number' || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    // Winsorize: a single comp at 400x mcap/TVL must not set a category's multiple.
    const w = clamp(ratio, 0.01, 5);
    all.push(w);
    if (!byCat.has(p.category)) byCat.set(p.category, []);
    byCat.get(p.category).push(w);
  }
  const global = median(all) ?? 0.2;
  const PRIOR = 8; // shrink thin categories toward the global median
  const out = new Map();
  const counts = new Map();
  for (const [cat, ratios] of byCat) {
    const m = median(ratios) ?? global;
    const shrunk = (ratios.length * m + PRIOR * global) / (ratios.length + PRIOR);
    out.set(cat, clamp(shrunk, CATEGORY_MULTIPLE_MIN, CATEGORY_MULTIPLE_MAX));
    counts.set(cat, ratios.length);
  }
  return { byCategory: out, counts, comps: all.length, global: clamp(global, CATEGORY_MULTIPLE_MIN, CATEGORY_MULTIPLE_MAX) };
}

function scoreProtocol(p, multiples, asOf) {
  const catMult = multiples.byCategory.get(p.category) ?? multiples.global;
  const change = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null;
  const growth = 1 + (clamp(change ?? 0, -50, 100) / 100) * 0.35;
  const age = ageDays(p.listed_at, asOf);
  const maturity = age == null ? 0.85 : 0.75 + 0.25 * Math.min(age, 1460) / 1460;
  const breadth = 1 + 0.04 * Math.min(Math.max((p.chains?.length ?? 1) - 1, 0), 4);
  const raw = p.tvl_usd * catMult * growth * maturity * breadth;
  return {
    implied: Math.max(1, Math.round(raw)),
    factors: {
      category_multiple: round3(catMult),
      growth_factor: round3(growth),
      maturity_factor: round3(maturity),
      breadth_factor: round3(breadth),
      change_7d: change,
      age_days: age,
    },
  };
}
function round3(x) { return Math.round(x * 1000) / 1000; }

// ---------- farm plans ----------
// Category-aware core actions. Each plan is 7 concrete steps with a cost
// band and a time band, generated from the protocol's own data (primary
// chain, category, TVL tier). Steps are plain text, 20-600 chars each.
const CORE_ACTIONS = {
  'Dexs': [
    'Swap a real amount through {name} on {chain} (at least 2 different pairs), keeping slippage under 0.5% and saving the transaction hashes.',
    'Add liquidity to one {name} pool with {capital} and keep the position open; if the pool has gauges or rewards, stake the LP token too.',
  ],
  'Lending': [
    'Supply {capital} of collateral to {name} on {chain} and leave it supplied; check the supply APY and health factor after the deposit confirms.',
    'Borrow a small, safe amount against the supply (under 40% loan-to-value), then repay it a week later to show both sides of the market.',
  ],
  'Yield': [
    'Deposit {capital} into one {name} vault or strategy on {chain} and leave it compounding; note the vault address and entry date.',
    'Claim or restake any vault rewards once, then move half the position to a second {name} vault to show breadth of use.',
  ],
  'Yield Aggregator': [
    'Deposit {capital} into one {name} vault or strategy on {chain} and leave it compounding; note the vault address and entry date.',
    'Claim or restake any vault rewards once, then move half the position to a second {name} vault to show breadth of use.',
  ],
  'Derivatives': [
    'Open a small, hedged position on {name} on {chain} (under 2x leverage) and close it after a few days; record entry and exit prices.',
    'Provide margin or liquidity to a {name} market with part of the {capital}, then withdraw only after at least two weeks.',
  ],
  'CDP': [
    'Open a vault on {name} on {chain}, lock {capital} of collateral and mint a modest amount of its stablecoin (under 40% collateral ratio).',
    'Repay part of the minted stablecoin after two weeks, then mint again, so the vault shows sustained activity rather than a one-off.',
  ],
  'Restaking': [
    'Restake {capital} through {name} on {chain} and delegate to an operator with a track record; keep the position through the snapshot window.',
    'Check the restaking rewards and operator status weekly; re-delegate once if a better operator appears, and keep the original receipt.',
  ],
  'RWA': [
    'Buy or mint {capital} of a tokenized asset on {name} on {chain} and hold it; save the asset details and the mint transaction hash.',
    'Use the asset a second time (transfer, redeem a small part, or use it as collateral) after two weeks to show it is held, not flipped.',
  ],
  'Payments': [
    'Send or receive at least two real payments through {name} on {chain} totalling {capital}, to different counterparties, and save the receipts.',
    'Set up a recurring payment or invoice through {name} and let it run for at least four weeks.',
  ],
  'Liquid Staking': [
    'Stake {capital} through {name} on {chain} and hold the liquid staking token; use it once in a supported DeFi pool.',
    'Unstake a small slice after a month and re-stake it, keeping most of the position staked the whole time.',
  ],
};
const DEFAULT_CORE = [
  'Use the main feature of {name} on {chain} with {capital}: make a real transaction (not a dust amount) and save the transaction hash.',
  'Use a second feature of {name} (a different pool, market or function) with part of the {capital} and keep both positions open.',
];

function gasText(chain) {
  const c = (chain ?? '').toLowerCase();
  if (c === 'ethereum') return '$5–$25 per transaction';
  if (['base', 'arbitrum', 'optimism', 'zksync era', 'polygon', 'linea', 'blast', 'mode', 'scroll', 'mantle', 'taiko'].includes(c)) return '$0.10–$2 per transaction';
  if (c === 'solana') return '$0.01–$0.50 per transaction';
  if (c === 'bsc') return '$0.20–$1 per transaction';
  return '$0.50–$5 per transaction';
}
function capitalTier(tvl) {
  if (tvl < 25_000_000) return { band: '$50–$150', keep: '$50', weeks: 6 };
  if (tvl < 150_000_000) return { band: '$150–$500', keep: '$150', weeks: 8 };
  return { band: '$500–$2,000', keep: '$500', weeks: 12 };
}
function fill(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

function farmPlan(p, asOf) {
  const chain = p.chains?.[0] ?? 'its main chain';
  const tier = capitalTier(p.tvl_usd);
  const age = ageDays(p.listed_at, asOf);
  const ageNote = age == null
    ? 'its listing date is not recorded in the snapshot'
    : `it has run without a token for about ${Math.round(age / 30)} months`;
  const vars = { name: p.name, chain, capital: tier.band, keep: tier.keep, weeks: tier.weeks };
  const core = CORE_ACTIONS[p.category] ?? DEFAULT_CORE;
  const steps = [
    `Set up a fresh wallet for ${p.name} on ${chain} and fund it with ${tier.band} plus gas money (${gasText(chain)}). Write the seed phrase on paper, keep it offline, and never share it with anyone. (Cost: ${tier.band} + gas · Time: 30 min)`,
    `Buy or bridge the asset ${p.name} uses on ${chain} through the protocol's own front end or a well-known exchange; check the contract address twice before sending. (Cost: ${tier.band} · Time: 15–30 min)`,
    fill(core[0], vars) + ` (Cost: ${tier.band} · Time: 30–60 min)`,
    fill(core[1], vars) + ` (Cost: part of ${tier.band} · Time: 30–60 min)`,
    `Repeat the core actions every week for ${tier.weeks} weeks, keeping at least ${tier.keep} deployed the whole time; log each transaction hash and date in a notes file. (Cost: gas only, ${gasText(chain)} · Time: 15 min/week)`,
    `Check ${p.name} points, roles and announcements weekly; ${p.name} has no token yet and ${ageNote}, so stay active through any snapshot window and do not withdraw early. (Cost: free · Time: 10 min/week)`,
    `At launch, claim only through ${p.name}'s official channels, verify the claim contract address in at least two places, then decide whether to hold or exit in tranches instead of selling everything at once. (Cost: gas · Time: 30 min)`,
  ];
  for (const s of steps) {
    if (s.length < 20 || s.length > 600) throw new Error(`farm step out of range (${s.length} chars) for ${p.slug}`);
  }
  return steps;
}

// ---------- main ----------
function parseArgs(argv) {
  const out = { input: null, output: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) out.input = argv[++i];
    else if (argv[i].startsWith('--input=')) out.input = argv[i].slice('--input='.length);
    else if (argv[i] === '--output' && argv[i + 1]) out.output = argv[++i];
    else if (argv[i].startsWith('--output=')) out.output = argv[i].slice('--output='.length);
  }
  return out;
}

// Grader defaults: the sealed snapshot lives at /input/snapshot.json and the
// only writable directory is /output. Local runs override with --input /
// --output / $MAKEFUN_OUTPUT_DIR; ./input and ./out are last-resort fallbacks
// for a local checkout with no mounted /input or /output.
function resolveInput(args) {
  const arg = args.input ?? '/input';
  const file = arg.endsWith('.json') ? resolve(arg) : join(resolve(arg), 'snapshot.json');
  if (existsSync(file)) return file;
  const local = join(__dirname, 'input', 'snapshot.json');
  if (existsSync(local)) return local;
  throw new Error(`no snapshot at ${file}: pass --input <snapshot.json|directory> or mount the sealed /input`);
}

function resolveOutput(args) {
  if (args.output) return resolve(args.output);
  if (process.env.MAKEFUN_OUTPUT_DIR) return resolve(process.env.MAKEFUN_OUTPUT_DIR);
  if (existsSync('/output') && statSync('/output').isDirectory()) return '/output';
  return join(__dirname, 'out');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = resolveInput(args);
  const outputDir = resolveOutput(args);

  const snapshot = JSON.parse(readFileSync(inputPath, 'utf8'));
  const asOf = snapshot.as_of ?? AS_OF_FALLBACK;
  const protocols = snapshot.protocols;
  if (!Array.isArray(protocols) || !protocols.length) throw new Error('snapshot has no protocols');
  for (const p of protocols) {
    for (const f of ['slug', 'name', 'category', 'chains', 'tvl_usd', 'change_7d', 'mcap_usd', 'listed_at', 'gecko_id', 'symbol']) {
      if (!(f in p)) throw new Error(`protocol ${p.slug ?? '?'} missing field ${f}`);
    }
  }
  const watchlist = snapshot.watchlist ?? [];
  const watchlistSet = new Set(watchlist);

  const multiples = buildCategoryMultiples(protocols);
  const farmable = protocols.filter(isFarmable);
  const setAside = protocols.filter((p) => isTokenless(p) && !isFarmable(p)).map((p) => ({
    slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd,
    reason: exclusionReason(p),
  }));
  const liveToken = protocols.filter((p) => !isTokenless(p));

  // score + sort (implied desc, TVL desc, slug asc) and enforce strict decrease
  const scored = farmable.map((p) => {
    const { implied, factors } = scoreProtocol(p, multiples, asOf);
    return { p, implied, factors };
  }).sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  for (let i = 1; i < scored.length; i++) {
    if (scored[i].implied >= scored[i - 1].implied) scored[i].implied = Math.max(1, scored[i - 1].implied - 1);
  }

  const missingWatchlist = watchlist.filter((s) => !farmable.some((p) => p.slug === s));
  if (missingWatchlist.length) throw new Error('watchlist not covered by farmable set: ' + missingWatchlist.join(', '));

  const rows = scored.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: s.factors.age_days,
    watchlist: watchlistSet.has(s.p.slug),
    implied_value_usd: s.implied,
    model: {
      category_multiple: s.factors.category_multiple,
      growth_factor: s.factors.growth_factor,
      maturity_factor: s.factors.maturity_factor,
      breadth_factor: s.factors.breadth_factor,
    },
    farm_steps: farmPlan(s.p, asOf),
  }));

  // ---------- write outputs ----------
  mkdirSync(outputDir, { recursive: true });
  const boardPath = join(outputDir, 'board.json');
  writeFileSync(boardPath, JSON.stringify({ rows }, null, 2) + '\n');

  const dashboardData = {
    generated_from: `DefiLlama snapshot as of ${asOf}`,
    as_of: asOf,
    floor_usd: snapshot.floor_usd ?? null,
    counts: {
      protocols_in_snapshot: protocols.length,
      live_token: liveToken.length,
      tokenless: protocols.length - liveToken.length,
      farmable_ranked: rows.length,
      set_aside: setAside.length,
      watchlist: watchlist.length,
    },
    category_multiples: Object.fromEntries([...multiples.byCategory.entries()].sort()),
    category_comp_counts: Object.fromEntries([...multiples.counts.entries()].sort()),
    global_multiple: multiples.global,
    method: `implied_value_usd = tvl_usd x category_multiple x growth_factor x maturity_factor x breadth_factor. Category multiple = median mcap/TVL of live-token protocols in the same category (ratios winsorized to [0.01, 5]; ${multiples.comps} comps in this snapshot), shrunk toward the global median (${multiples.global.toFixed(3)}) with prior weight 8, clamped to [0.05, 1.5]; categories with no live comps use the global median. Growth = 1 + clamp(change_7d, -50, +100)/100 x 0.35. Maturity = 0.75 + 0.25 x min(age_days, 1460)/1460 (0.85 when listing date unknown). Breadth = 1 + 0.04 x min(chains - 1, 4).`,
    rows,
    set_aside: setAside,
  };
  writeFileSync(join(outputDir, 'data.js'), `window.RADAR = ${JSON.stringify(dashboardData)};\n`);

  const dashboardSrc = join(__dirname, 'dashboard');
  const dashboardDst = join(outputDir, 'dashboard');
  cpSync(dashboardSrc, dashboardDst, { recursive: true });
  const shotsSrc = join(__dirname, 'screenshots');
  const shotsDst = join(outputDir, 'screenshots');
  if (existsSync(shotsSrc)) cpSync(shotsSrc, shotsDst, { recursive: true });

  const dossier = buildDossier(outputDir, {
    text_max_bytes: 65536,
    screenshots: { max: 4, max_bytes: 524288 },
    dashboard: { max_files: 400, max_bytes: 4194304 },
  });
  writeFileSync(join(outputDir, 'dossier.json'), dossier);

  const top = rows[0];
  console.log(`board: ${rows.length} rows (watchlist ${watchlist.length} covered), top: ${top.name} ${fmtUsd(top.implied_value_usd)} implied on ${fmtUsd(top.tvl_usd)} TVL`);
  console.log(`set aside: ${setAside.length} token-less protocols excluded (live-token: ${liveToken.length})`);
  console.log(`wrote ${boardPath}, data.js, dashboard/, screenshots/, dossier.json`);
}

main();
