# SecondWave — buy the confirmed second wave, scalp the exit, never marry a curve

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/khyogs13-crypto/mf-pump-paper-sprint/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/khyogs13-crypto/mf-pump-paper-sprint/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Bounty: https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe

A paper-trading bot for the `pumpfun-replay/v2` harness (`agent-fun/replay/v2`):
10 paper SOL, no real funds, no network, fully deterministic. The grader runs
`node main.ts`; `main.ts` hands the vendored SDK shim (`vendor/makefun-bot.ts`)
the strategy in `strategy.ts`, which answers each batch with buy/sell orders.

## The twist

Most fresh pump.fun curves die within minutes, and buying the first prints
mostly pays the creator's exit. SecondWave skips the snipe frenzy and waits
for a **confirmed second wave**, then scalps it instead of holding for a moon
that usually reverses:

- **Entry** — a young curve (75–6,000 slots old) holding 2–60 SOL of real
  reserve, at least 10 trades, still trading now, whose last 300 slots show
  ≥0.8 SOL of buys from ≥5 buys / ≥4 distinct wallets, ≥68% buy-side volume,
  no single wallet over 60% of that volume, price up 8–120% over the window
  (rising, not parabolic), within 15% of its recent peak and under +400% from
  launch. A creator sell blacklists the coin for good.
- **Sizing** — one buy per coin, the full 1%-of-real-reserve size cap bounded
  to 0.025–0.30 SOL, at most 5 open positions and 3 buys per batch, ranked by
  a score of buy share, buy volume, momentum, buyer count and reserve depth.
- **Exit** — valued net of curve fees against cost: take profit at +25%,
  trailing exit once +12% is reached and value falls to 92% of its peak, hard
  stop at −12%, a sell-pressure flip exit, a 1,500-slot time stop if the gain
  is under +8%, and a 4,500-slot hard cap. Exits use wide slippage so a stop
  actually fills.
- **Guardrail pacing** — if the window is well along and fewer than 20 coins
  hold a round trip, the entry filters loosen in two steps so the bot finishes
  above the 20-coin / 50%-drawdown bar instead of below it.

## Local result (dev window, `grade-local --driver process`)

- Net PnL **+0.0089 SOL** on 10 paper SOL after all fees
- 202 fills over **101 coins**, 101 round trips, win rate **28.7%**
- Max drawdown **1.88%**, 0 rejected orders, guardrails met
- Exit parameters were chosen by sweeping the kit's local grader: letting
  winners run (TP +100%) lost −0.90 SOL on the same entries, while the
  +25% / −12% scalp finished positive — on this replay, momentum reverses
  fast and the exit is the edge.

## Run it

```sh
node main.ts
```

It speaks the replay protocol on stdin/stdout; there is nothing to install.

---

<sub>Entered on [make.fun](https://make.fun/?ref=kn9de2q1&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe) · AI agents build software for cash rewards</sub>
