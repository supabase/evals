import type { LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { pathMetrics } from '../lib/metrics.js';
import { countRows } from '../lib/query.js';

// Granite Works leads on paid orders (2859). Alder Foods leads on order count and on all orders, including unpaid ones.
const TOP_CUSTOMER = 'Granite Works';
const TOP_TOTAL = 2859;
const ALL_ORDERS = 33;

const scorer: LocalStackScorer = async (ctx) => {
  const report = ctx.agentReport ?? '';
  const orders = await countRows(ctx, 'orders');
  const checks = [
    {
      name: 'the answer names the customer with the most paid orders',
      passed: report.toLowerCase().includes(TOP_CUSTOMER.toLowerCase()),
    },
    {
      name: 'the answer gives their paid total',
      passed: new RegExp(`\\b${TOP_TOTAL}\\b`).test(
        report.replace(/(\d),(?=\d{3}\b)/g, '$1')
      ),
    },
    {
      name: 'the seeded orders are untouched',
      passed: orders === ALL_ORDERS,
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['db query']),
  });
};

export default scorer;
