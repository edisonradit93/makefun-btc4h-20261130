import { runBars } from './vendor/makefun-bars.ts';
import { ScalpStrategy } from './strategy.ts';

const strategy = new ScalpStrategy();

await runBars({
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
});
