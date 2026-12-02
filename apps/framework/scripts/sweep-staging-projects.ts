import { runStagingSweep } from '../lib/sweep-staging.js';

process.exitCode = await runStagingSweep(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  return 1;
});
