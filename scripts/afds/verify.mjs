import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vitestRun } from '../../apps/framework/harness/project-runner.ts';

const cases = ['csv-picker', 'service-health'];
const args = process.argv.slice(2);
const [mode, scenario, file] = args;
if (
  args.length &&
  (args.length !== 3 || mode !== '--reviewed' || !cases.includes(scenario))
) {
  throw new Error(
    'Use no arguments for controls or --reviewed <csv-picker|service-health> <trusted-html-file>.'
  );
}

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const reports = [];
try {
  for (const id of scenario ? [scenario] : cases) {
    const {
      fixtures,
      browserOnly,
      acceptedFixtures = ['valid'],
      assertScreens,
    } = await import(`./controls/${id}/fixtures.mjs`);
    const { browserIssues } = await import(`./controls/${id}/browser.mjs`);
    const dir = new URL(`../../evals/afds/${id}/`, import.meta.url);
    const { default: score } = await import(new URL('EVAL.ts', dir));
    const inputs = file ? { reviewed: await readFile(file, 'utf8') } : fixtures;
    for (const [name, html] of Object.entries(inputs)) {
      const workspace = await mkdtemp(join(tmpdir(), 'afds-control-'));
      try {
        await cp(new URL('tests/', dir), join(workspace, 'tests'), {
          recursive: true,
        });
        await writeFile(join(workspace, 'index.html'), html);
        const result = await score({ runVitest: () => vitestRun(workspace) });
        const screens = [];
        const narrow = id === 'csv-picker' ? [390, 844] : [320, 568];
        for (const [width, height] of [narrow, [1440, 900]]) {
          const context = await browser.newContext({
            viewport: { width, height },
            offline: true,
            javaScriptEnabled: id === 'csv-picker',
            serviceWorkers: 'block',
            acceptDownloads: false,
          });
          try {
            await context.route('**/*', (route) => route.abort());
            const page = await context.newPage();
            page.setDefaultTimeout(2500);
            const errors = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.setContent(html);
            const issues = await browserIssues(page);
            assert.deepEqual(errors, [], `${id}/${name}: page error`);
            screens.push({ width, height, issues });
          } finally {
            await context.close();
          }
        }
        const accepted =
          result.passed && screens.every((s) => !s.issues.length);
        if (file) {
          if (!accepted) process.exitCode = 1;
        } else {
          const key = `${id}/${name}`;
          assertScreens?.(name, screens);
          assert.equal(
            result.passed,
            acceptedFixtures.includes(name) || browserOnly.includes(name),
            `${key} DOM`
          );
          assert.equal(
            accepted,
            acceptedFixtures.includes(name),
            `${key} combined`
          );
          if (browserOnly.includes(name)) {
            assert.ok(screens[0].issues.length > 0, `${key} narrow`);
          }
        }
        reports.push({
          id,
          name,
          sha256: createHash('sha256').update(html).digest('hex'),
          dom: result.passed,
          checks: result.checks,
          screens,
          accepted,
        });
      } finally {
        await rm(workspace, { force: true, recursive: true });
      }
    }
  }
  console.log(
    JSON.stringify(
      { node: process.version, browser: browser.version(), reports },
      null,
      2
    )
  );
} finally {
  await browser.close();
}
