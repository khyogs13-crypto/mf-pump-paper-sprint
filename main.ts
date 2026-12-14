// Paper-trading entry for pumpfun-replay/v2: 10 paper SOL, no real funds,
// no network. The harness speaks agent-fun/replay/v2 on stdin/stdout; the
// vendored shim owns the wire and strategy.ts decides the orders.

import { runBot } from './vendor/makefun-bot.ts';
import { onBatch } from './strategy.ts';

await runBot({ onBatch });
