import {
  chartTick,
  hasUtcTimeline,
} from '../../../../evals/afds/service-health/tests/update-time.ts';

function readReport(tick) {
  const issues = [];
  const viewport = document.documentElement;
  // the browser rounds client dimensions to whole pixels
  const tolerance = 1;
  if (viewport.scrollWidth > viewport.clientWidth + tolerance) {
    issues.push('Report overflows the viewport horizontally');
  }
  function outside(start, end, min, max) {
    return start < min - tolerance || end > max + tolerance;
  }

  function clipped(rect, el, css) {
    const box = el.getBoundingClientRect();
    const x = box.left + el.clientLeft;
    const y = box.top + el.clientTop;
    // scrolling cannot bring fixed content into view
    if (
      css.position === 'fixed' &&
      rect.bottom > viewport.clientHeight + tolerance
    )
      return true;
    if (
      css.overflowX !== 'visible' &&
      outside(rect.left, rect.right, x, x + el.clientWidth)
    )
      return true;
    if (
      ['clip', 'hidden'].includes(css.overflowY) &&
      outside(rect.top, rect.bottom, y, y + el.clientHeight)
    )
      return true;
    if (!css.clipPath.startsWith('inset(')) return false;
    const values = css.clipPath.slice(6, -1).split(' round ')[0].split(' ');
    const [top, right = top, bottom = top, left = right] = values;
    const offset = (v, size) =>
      v.endsWith('%')
        ? (Number.parseFloat(v) * size) / 100
        : Number.parseFloat(v);
    return (
      outside(
        rect.left,
        rect.right,
        box.left + offset(left, box.width),
        box.right - offset(right, box.width)
      ) ||
      outside(
        rect.top,
        rect.bottom,
        box.top + offset(top, box.height),
        box.bottom - offset(bottom, box.height)
      )
    );
  }

  function visible(element, rect) {
    if (
      !rect.width ||
      !rect.height ||
      rect.top < -tolerance ||
      outside(rect.left, rect.right, 0, viewport.clientWidth)
    )
      return false;
    // a child can restore inherited visibility but cannot undo a transparent parent
    if (getComputedStyle(element).visibility !== 'visible') return false;
    for (let el = element; el; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (Number(css.opacity) === 0 || clipped(rect, el, css)) return false;
    }
    return true;
  }

  // only the alpha channel can make black text transparent
  const transparent = (paint) => /(?:^rgba\([^)]*,|\/)\s*0\)$/.test(paint);

  function visibleText(container, separator = ' ') {
    const nodes = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const parts = [];
    const range = document.createRange();
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      if (!node.textContent.trim()) continue;
      const label = node.parentElement.closest('svg text');
      if (label && tick.test(label.textContent)) continue;
      const style = getComputedStyle(node.parentElement);
      const ink = style.webkitTextFillColor || style.color;
      if (
        transparent(ink) &&
        !(style.backgroundClip === 'text' && style.backgroundImage !== 'none')
      )
        continue;
      range.selectNodeContents(node);
      if (visible(node.parentElement, range.getBoundingClientRect()))
        parts.push(node.textContent);
    }
    return parts.join(separator);
  }

  const heading = document.querySelector('h1');
  if (!heading || !/service\s+health/i.test(visibleText(heading)))
    issues.push('Service health heading is not visible');
  const shapes = document.querySelectorAll(
    'svg :is(path, polyline, polygon, rect, line, circle, use)'
  );
  const hasGraphic = [...shapes].some((shape) => {
    const css = getComputedStyle(shape);
    const painted = (color, opacity) =>
      color !== 'none' && !transparent(color) && Number(opacity) > 0;
    return (
      shape.getClientRects().length > 0 &&
      (painted(css.fill, css.fillOpacity) ||
        painted(css.stroke, css.strokeOpacity)) &&
      visible(shape, shape.ownerSVGElement.getBoundingClientRect())
    );
  });
  if (!hasGraphic) issues.push('Latency graphic is not visible');

  const tables = document.querySelectorAll(
    'table, [role="table"], [role="grid"]'
  );
  const lines = [...tables].flatMap((table) => {
    const rows = [...table.querySelectorAll('tr, [role="row"]')].map((row) =>
      [...row.children].map((cell) => visibleText(cell, ''))
    );
    // a spanning title can precede the service headers
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const columns = Array.from({ length: width }, (_, i) =>
      rows.map((row) => row[i])
    );
    return [...rows, ...columns].map((line) => line.join(' ').toLowerCase());
  });
  return { issues, visible: visibleText(document.body), lines };
}

export async function browserIssues(page) {
  const { issues, visible, lines } = await page.evaluate(readReport, chartTick);
  for (const name of ['Realtime', 'Database', 'Auth', 'Storage']) {
    const status = name === 'Realtime' ? 'degraded' : 'operational';
    if (
      !lines.some((line) => {
        const labels = line.match(
          /\b(?:not\s+|no longer\s+|non[- ])?(?:degraded|operational)\b/g
        );
        return (
          new RegExp(`\\b${name}\\b`, 'i').test(line) &&
          labels?.every((label) => label === status)
        );
      })
    )
      issues.push(
        `${name} and its expected status (${status}) are not visible together`
      );
  }
  if (!/#\s*1842\b/.test(visible))
    issues.push('Incident ID is missing from rendered text');
  if (!hasUtcTimeline(visible))
    issues.push(
      'The visible timeline must show the incident start at 09:14 UTC and the next update at 10:00 UTC'
    );
  return issues;
}
