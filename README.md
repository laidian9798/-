# Token Launch Radar — make.fun bounty token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/laidian9798/-/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/laidian9798/-/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A ranked board of pre-token protocols with an implied value and a concrete
farm plan for each one, built offline from a single frozen DefiLlama snapshot.

- Bounty: https://make.fun/bounty/token-radar-01
- Deadline: 2026-12-14 18:00 Beijing time (2026-12-14T10:00:00Z)
- Prize: $1,325 USDC on Solana in total — 1st $1,000, 2nd–5th $50 each,
  6th–10th $25 each. Winner claims with the Solana wallet that signed the work.

## How to run

```sh
# local build (Node 22.18+, standard library only, no network)
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# the grader runs it as: node main.ts  (reads /input/snapshot.json, writes /output/)
```

`main.ts` reads the snapshot, writes `board.json` (`{ rows: [...] }`) and
`data.js`, copies `dashboard/` and `screenshots/` into the output directory,
and writes `dossier.json` with `buildDossier` from `vendor/makefun-board.ts`
(the kit's vendored library — the only file copied from the kit).

To re-take the screenshots after changing the dashboard, open
`out/dashboard/index.html` in a browser at 1440×900 and capture:
`1-board.png` (leaderboard), `2-detail.png` (a protocol's detail view),
`3-filtered.png` (watchlist-only filter), then re-run `main.ts` so the
dossier embeds the new images. The screenshots in this repo were taken with
a small CDP-over-pipe script against the sandboxed Chromium; any equivalent
1440×900 capture works.

## Approach

Snapshot (2026-11-14, DefiLlama): 758 protocols at TVL ≥ $5M, floor $50M,
watchlist 40. Of the 758, 416 record a live token and 342 record none.

**Board = all 198 farmable pre-token protocols.** A protocol is farmable
when it records no token and is not a wrapped / staked / bridged product and
not a CEX or liquid-staking product: name not ending in a version marker
(`V2`, `2.0`, …), category not Bridge / Canonical Bridge / Liquid Staking /
Liquid Restaking / Restaked BTC / CEX, name carrying no whole word
`wrapped` / `staked` / `staking`, name not starting with an exchange
(Binance, Coinbase, Bybit, Kraken, Bitget, OKX, Bitfinex, Gemini). The
40-protocol watchlist is fully inside this set; the other 144 token-less
protocols are listed in the dashboard as "set aside" with their reason, and
the 416 live-token protocols are counted, not ranked — a launch radar ranks
what has not launched yet.

**Value model** — everything comes from the snapshot itself, no hardcoded
names:

```
implied_value = TVL × category_multiple × growth_factor × maturity_factor × breadth_factor
```

- `category_multiple`: median mcap/TVL of live-token protocols in the same
  category (128 usable comps in this snapshot; 16 zero-mcap tokens excluded),
  ratios winsorized to [0.01, 5] — one comp sits at 400× — then shrunk toward
  the global median (0.214) with prior weight 8, so thin categories (n = 1–2)
  stay near the global prior instead of inheriting a single noisy comp.
  Clamped to [0.05, 1.5]; categories with no live comps use the global median.
- `growth_factor`: `1 + clamp(change_7d, −50, +100)/100 × 0.35`.
- `maturity_factor`: `0.75 + 0.25 × min(age_days, 1460)/1460`; 0.85 when the
  listing date is unknown.
- `breadth_factor`: `1 + 0.04 × min(chains − 1, 4)`.

**Farm plans**: 7 steps per protocol, generated from its own data — primary
chain (gas band), TVL tier (capital band $50–$150 / $150–$500 / $500–$2,000),
category (category-specific core actions for Dexs, Lending, Yield, CDP,
Derivatives, Restaking, RWA, …), and age (how long it has run without a
token). Every step states a cost and a time.

**Dashboard** (`dashboard/index.html`, `app.css`, `app.js` — 16,262 bytes
total, no network, no external URLs): search, category / chain filters,
watchlist-only toggle, sort by implied value / TVL / 7d change / age, a
detail drawer with the full model breakdown and the 7-step farm plan, and the
set-aside list with reasons.

## Test results (local, 2026-12-01)

- `node gatecheck.mjs out <snapshot>` — **all 7 sealed gates pass**:
  dashboard_files, board_file, sorted_by_value, coverage, farm_steps,
  screenshots, dossier_matches (byte-identical to the gate's own
  `buildDossier('/output', {text_max_bytes: 65536})` recomputation).
- Board: **198 rows** (watchlist 40/40 covered, 158 rows beyond the
  watchlist), ranks exactly 1–198, implied values strictly non-increasing.
  Top: Steakhouse Financial $1.40B implied on $2.75B TVL; median implied
  $5.0M; smallest $832K. Farm steps: 7 per row, 149–275 chars each.
- Determinism: two full runs produce byte-identical `board.json`,
  `data.js` and `dossier.json`.
- Screenshots: 3 PNGs, 1440×900 each, 240–247 KiB each (≤ 512 KiB cap);
  visually verified — leaderboard, protocol detail (Polymarket
  International), watchlist-only filter view.
- `out/` in this folder is the local build output (what the grader would
  see in `/output`).

## Files

```
main.ts                  entry point (Node 22.18+, stdlib only)
dashboard/               index.html, app.css, app.js (static, offline)
screenshots/              1-board.png, 2-detail.png, 3-filtered.png
vendor/makefun-board.ts  kit library that writes dossier.json (verbatim)
gatecheck.mjs            local mirror of the 7 sealed gates
LICENSE                  MIT
out/                     local build output (board.json, data.js, dossier.json, …)
```

## What remains for submission

1. **GitHub repo** — public, under the user's account, created after the
   competition start (2026-11-14), MIT license (included), root `main.ts`.
   Not created yet: still waiting on repo-creation permission.
2. **make.fun login** — with the user's Solana wallet (Phantom; address on
   file). The wallet address is known; logging in on make.fun is still to do.
   The prize is claimed by signing with that same wallet.
3. **Submit** via the official make.fun submit flow (repo link + submission
   number), attaching the AI coding-agent session record for this work.
   Max 5 submissions/day, 10 total. Confirm on the submit page that entry is
   free (the bounty pages carry no fee note; this was not verified
   logged-in).
