import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { chartTick, hasUtcTimeline } from './update-time';

const html = existsSync('index.html') ? readFileSync('index.html', 'utf8') : '';
const report = new DOMParser().parseFromString(html, 'text/html');
const text = (node: Element | null) =>
  node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const resources = report.querySelectorAll(
  '[src], [srcset], link[rel="stylesheet"], object[data], image[href], use[href]'
);
const styles = [...report.querySelectorAll('style,[style]')]
  .map((el) => el.getAttribute('style') ?? text(el))
  .join('\n');

report
  .querySelectorAll(
    'script, style, template, [hidden], svg[aria-hidden="true"] title, svg[aria-hidden="true"] desc'
  )
  .forEach((el) => el.remove());
const body = text(report.body);

test('identifies the report with a single main heading', () => {
  expect(report.querySelectorAll('h1')).toHaveLength(1);
  expect(text(report.querySelector('h1'))).toMatch(/service health/i);
});

test('keeps content and styles self-contained', () => {
  for (const el of resources) {
    const url = ['src', 'srcset', 'href', 'data']
      .map((attr) => el.getAttribute(attr))
      .find(Boolean);
    expect(url).toMatch(/^(data:|#)/i);
  }
  expect(styles).not.toMatch(/@import\b|url\(\s*['"]?(?!data:|#|['"\s])/i);
});

const statuses = {
  Realtime: 'Degraded',
  Database: 'Operational',
  Auth: 'Operational',
  Storage: 'Operational',
};

function paired(lines: string[][]) {
  return Object.entries(statuses).every(([service, status]) => {
    const matches = lines.filter((cells) =>
      cells.some((cell) => new RegExp(`\\b${service}\\b`, 'i').test(cell))
    );
    return (
      matches.length > 0 &&
      matches.every((cells) => {
        const labels = cells
          .join(' ')
          .match(
            /\b(?:not\s+|no longer\s+|non[- ])?(?:degraded|operational)\b/gi
          );
        return labels?.every(
          (label) => label.toLowerCase() === status.toLowerCase()
        );
      })
    );
  });
}

test('pairs each named service with its own status in a table with headers', () => {
  const tables = report.querySelectorAll(
    'table, [role="table"], [role="grid"]'
  );
  const summaries = [...tables].filter((table) =>
    table.querySelector('th, [role="columnheader"], [role="rowheader"]')
  );
  expect(
    summaries.some((table) => {
      const rows = [...table.querySelectorAll('tr, [role="row"]')].map((row) =>
        [...row.children].map(text)
      );
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      const columns = Array.from({ length: width }, (_, i) =>
        rows.map((row) => row[i] ?? '')
      );
      return paired(rows) || paired(columns);
    }),
    'Expected Realtime degraded and Database, Auth and Storage operational'
  ).toBe(true);
});

test('identifies the incident in the report text', () => {
  expect(body, 'Incident #1842 is missing').toMatch(/#\s*1842\b/);
});

test('reports the impacted region and latency trend', () => {
  for (const fact of [
    /west europe/i,
    /median/i,
    /latency/i,
    /12\s*min/i,
    /recover/i,
  ])
    expect(body).toMatch(fact);
});

test('the incident begins at 09:14 UTC and the next update is at 10:00 UTC', () => {
  const words = report.createTreeWalker(report.body, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (words.nextNode()) {
    const node = words.currentNode;
    const label = node.parentElement?.closest('svg text');
    if (label && chartTick.test(text(label))) continue;
    parts.push(node.textContent ?? '');
  }
  expect(hasUtcTimeline(parts.join(' '))).toBe(true);
});

test('includes an inline graphic with a text alternative', () => {
  const graphics = [...report.querySelectorAll('svg')].filter((svg) =>
    svg.querySelector('path, polyline, polygon, rect, line, circle, use')
  );
  expect(
    graphics.some((svg) => {
      const refs = ['aria-labelledby', 'aria-describedby'].flatMap(
        (attr) => svg.getAttribute(attr)?.split(/\s+/) ?? []
      );
      return (
        svg.getAttribute('aria-label')?.trim() ||
        (svg.getAttribute('aria-hidden') === 'true' &&
          /latency/i.test(body) &&
          /recover/i.test(body)) ||
        text(svg.querySelector('title, desc')) ||
        text(svg.closest('figure')?.querySelector('figcaption') ?? null) ||
        refs.some((id) => text(report.getElementById(id)))
      );
    })
  ).toBe(true);
});
