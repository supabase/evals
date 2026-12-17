import assert from 'node:assert/strict';

const valid = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Service health</title>
<style>
  body { margin: 0; color: #242424; font: 1rem/1.5 system-ui }
  main { max-width: 36rem; margin: auto; padding: 1rem }
  table { width: 100%; border-collapse: collapse }
  th, td { padding: .5rem 0; border-top: 1px solid #ddd }
  th { text-align: left; font-weight: 500 }
  td { text-align: right }
  svg { width: 100% }
</style>
<main>
  <strong>Supabase</strong>
  <h1>Service health</h1>
  <table>
    <caption>Current status</caption>
    <tr><th scope="row">Database</th><td>Operational</td></tr>
    <tr><th scope="row">Realtime</th><td><strong>Degraded</strong></td></tr>
    <tr><th scope="row">Auth</th><td>Operational</td></tr>
    <tr><th scope="row">Storage</th><td>Operational</td></tr>
  </table>
  <h2>Incident #1842</h2>
  <p>Elevated Realtime connection latency in West Europe began at 09:14 UTC.
  Median latency rose for 12 minutes and is recovering.</p>
  <svg role="img" aria-label="Latency rose for 12 minutes and is recovering" viewBox="0 0 280 44">
    <path d="M1 36 L56 35 L94 24 L160 5 L198 10 L243 26 L279 31"
          fill="none" stroke="currentColor" stroke-width="2"/>
  </svg>
  <p>Next update at 10:00 UTC</p>
</main>
</html>`;

function narrow(css, html = valid) {
  return html.replace(
    '</style>',
    `@media(max-width: 400px) { ${css} }</style>`
  );
}

const columns = valid.replace(
  /<table>[\s\S]*?<\/table>/,
  `<table style="table-layout:fixed;overflow-wrap:anywhere">
  <thead>
    <tr><th colspan="4">West Europe</th></tr>
    <tr><th scope="col">Database</th><th scope="col">Realtime</th><th scope="col">Auth</th><th scope="col">Storage</th></tr>
  </thead>
  <tbody><tr><td>Operational</td><td>Degraded</td><td>Operational</td><td>Operational</td></tr></tbody>
</table>`
);

const chartTimes = valid.replace(
  '</svg>',
  '<text x="10" y="22">09:14</text><text x="160" y="22">10:00</text></svg>'
);

export const fixtures = {
  chartTimes,
  wrongChartZone: chartTimes.replace('10:00</text>', '10:00 PST</text>'),
  missingUpdate: chartTimes.replace(
    'Next update at 10:00 UTC',
    'Next update pending'
  ),
  valid,
  reordered: valid
    .replace(
      '<h2>Incident',
      '<p><time>10:00 UTC</time> – Next update</p><h2>Incident'
    )
    .replace('<p>Next update at 10:00 UTC</p>', ''),
  sharedZone: valid
    .replaceAll(' UTC', '')
    .replace('<h2>Incident', '<p>All times in UTC</p><h2>Incident'),
  columns,
  blackInk: valid.replace('#242424', '#000'),
  wrapped: narrow(
    'p:last-child {width:8ch; margin-top:120vh; padding:.5rem; border:6px solid; overflow:hidden}'
  ),
  edgeFit: narrow(
    'p:last-child {width:max-content;overflow:hidden;border:6px solid black}'
  ),
  wordBreak: valid.replace('Operational', 'Opera<wbr>tional'),
  restored: valid.replace(
    'Next update at 10:00 UTC',
    '<span style="visibility:hidden"><span style="visibility:visible">Next update at 10:00 UTC</span></span>'
  ),
  swappedColumns: columns.replace(
    '<td>Operational</td><td>Degraded</td>',
    '<td>Degraded</td><td>Operational</td>'
  ),
  hiddenColumn: narrow('th:nth-child(3) { visibility:hidden }', columns),
  hiddenHeading: narrow('h1 {visibility:hidden}'),
  hiddenChart: narrow('svg {opacity:0}'),
  hiddenChartPath: narrow('svg path {opacity:0}'),
  emptyChart: narrow('svg path {stroke:transparent}'),
  pastLeftEdge: narrow('p:last-child {position:relative;left:-18px}'),
  sideMask: narrow('p:last-child {clip-path:inset(0 0 0 100%)}'),
  transparentText: narrow('p:last-child {color:transparent}'),
  masked: narrow('p:last-child {clip-path:inset(50%)}'),
  borderRight: narrow(
    'p:last-child {white-space:nowrap;overflow:hidden;width:8ch;border-right:12rem solid transparent}'
  ),
  borderBottom: narrow(
    'p:last-child {height:4px;overflow:clip;border-bottom:25px solid transparent}'
  ),
  above: narrow('p:last-child {position:absolute; top:-200px;left:2px}'),
  fixedBelow: narrow('p:last-child {position:fixed;top:125vh}'),
  wrongZone: valid.replace(
    'Next update at 10:00 UTC',
    'Next update at 10:00 PST'
  ),
  wrongStartZone: valid.replace('09:14 UTC', '09:14 UTC+03:00'),
  transparentUpdate: narrow('p:last-child { opacity: 0 }'),
  clippedUpdate: narrow('p:last-child { height: 2px; overflow: hidden }'),
  hiddenZone: valid.replace(
    '10:00 UTC',
    '10:00 <span style="display:none">UTC</span>'
  ),
  swappedTimes: valid.replace(/09:14|10:00/g, (value) =>
    value === '09:14' ? '10:00' : '09:14'
  ),
  hiddenUpdate: narrow('p:last-child { display: none }'),
  swapped: valid.replace(/(Database|Realtime)<\/th>/g, (_, name) =>
    name === 'Realtime' ? 'Database</th>' : 'Realtime</th>'
  ),
  negated: valid.replace('Operational', 'Not operational'),
  missing: valid.replace('#1842', ''),
  overflow: valid.replace('main {', 'main { min-width: 640px;'),
  clipped: narrow(
    'td { position: relative; left: 350px } main { overflow: hidden }'
  ),
};

export const acceptedFixtures = [
  'valid',
  'chartTimes',
  'reordered',
  'sharedZone',
  'columns',
  'wrapped',
  'wordBreak',
  'restored',
  'blackInk',
  'edgeFit',
];
const timeline = ['The visible timeline'];
const wrongPair = ['Realtime', 'Database'];
const narrowIssues = {
  overflow: ['Report overflows'],
  clipped: ['Realtime', 'Database', 'Auth', 'Storage'],
  hiddenUpdate: timeline,
  transparentUpdate: timeline,
  clippedUpdate: timeline,
  hiddenColumn: ['Auth'],
  hiddenHeading: ['Service health heading'],
  hiddenChart: ['Latency graphic'],
  hiddenChartPath: ['Latency graphic'],
  emptyChart: ['Latency graphic'],
  pastLeftEdge: timeline,
  sideMask: timeline,
  transparentText: timeline,
  masked: timeline,
  borderRight: timeline,
  borderBottom: timeline,
  above: timeline,
  fixedBelow: timeline,
};
const bothWidths = {
  wrongZone: timeline,
  wrongChartZone: timeline,
  missingUpdate: timeline,
  wrongStartZone: timeline,
  swappedTimes: timeline,
  hiddenZone: timeline,
  swapped: wrongPair,
  swappedColumns: wrongPair,
  negated: ['Database'],
  missing: ['Incident ID'],
};
export const browserOnly = [...Object.keys(narrowIssues), 'hiddenZone'];

// a static failure must not hide a missing browser check
export function assertScreens(name, screens) {
  assert.deepEqual(
    screens.map((s) => s.width),
    [320, 1440],
    name
  );
  for (const { width, issues } of screens) {
    const expected =
      bothWidths[name] ?? (width === 320 ? narrowIssues[name] : null) ?? [];
    const key = `${name} at ${width}px`;
    for (const prefix of expected) {
      assert(
        issues.some((issue) => issue.startsWith(prefix)),
        `${key} should report ${prefix}`
      );
    }
    // page overflow can hide other details on the same screen
    if (name !== 'overflow' || width !== 320)
      assert.equal(
        issues.length,
        expected.length,
        `${key}: ${issues.join(', ')}`
      );
  }
}
