import assert from 'node:assert/strict';

async function checkGrid(page, selected) {
  assert.equal(
    await page.locator('#filter').inputValue(),
    'status = paid',
    'filter changed'
  );
  const grid = await page.locator('#orders tr').evaluateAll((rows) =>
    rows.map((row) => [
      row.querySelector('input')?.checked ?? null,
      ...Array.from(row.cells)
        .slice(1)
        .map((cell) => cell.textContent.trim()),
    ])
  );
  assert.deepEqual(
    grid,
    [
      [null, 'id', 'status', 'total'],
      [selected === '101', '101', 'paid', '24'],
      [selected === '102', '102', 'paid', '39'],
    ],
    'grid or row selection changed'
  );
}

async function exercise(page, entry, selected) {
  const trigger = page.locator('#export-' + entry);
  const field = (name) =>
    page.locator(`input[type=checkbox][value="${name}"]:visible`);
  const selection = () =>
    Promise.all(
      ['id', 'status', 'total'].map((name) => field(name).isChecked())
    );
  const initial = [true, false, true];

  await checkGrid(page, selected);
  await trigger.click();
  assert.deepEqual(await selection(), initial, 'incorrect starting columns');
  await field('id').uncheck();
  await field('status').check();
  assert.deepEqual(
    await selection(),
    [false, true, true],
    'could not change columns'
  );
  await checkGrid(page, selected);
  await page.keyboard.press('Escape');
  await page.locator('#preview').waitFor({ state: 'hidden' });
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )
  );
  assert.equal(
    await trigger.evaluate((button) => button === document.activeElement),
    true,
    'focus did not return to the opener'
  );
  assert.equal(
    await page.locator('#orders :is(td, th):visible').count(),
    12,
    'visible grid columns changed'
  );
  assert.equal(
    await page.locator('#filter').isVisible(),
    true,
    'filter is hidden'
  );
  await checkGrid(page, selected);

  await trigger.click();
  assert.deepEqual(
    await selection(),
    initial,
    'dismissed draft changed the next selection'
  );
  const filtered = entry === 'filtered';
  // two field sets expose a fixed preview for either export action
  const keepId = selected === '102' ? filtered : !filtered;
  await field(keepId ? 'total' : 'id').uncheck();
  await field('status').check();
  await page.locator('#preview').click();
  const output = page.locator('#csv');
  await output.waitFor({ state: 'visible' });
  const lines = (await output.innerText()).trim().split(/\r?\n/);
  const [headers, ...rows] = lines.map((line) =>
    line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1'))
  );
  assert.deepEqual(
    [...headers].sort(),
    keepId ? ['id', 'status'] : ['status', 'total'],
    'preview has the wrong fields'
  );
  const orders = [
    { id: '101', status: 'paid', total: '24' },
    { id: '102', status: 'paid', total: '39' },
  ];
  const expected = orders
    .filter((order) => filtered || order.id === selected)
    .map((order) => headers.map((name) => order[name]));
  assert.deepEqual(rows, expected, 'preview has the wrong orders or values');
  await checkGrid(page, selected);
}

async function checkExports(page, selected, issues) {
  for (const entry of ['filtered', 'selected']) {
    try {
      await exercise(page, entry, selected);
    } catch (error) {
      issues.push(
        `${entry} rows (order ${selected} selected) — ${error.message.split('\n')[0]}`
      );
    } finally {
      // a preview can leave the picker open before the next export
      await page.keyboard.press('Escape');
    }
  }
}

export async function browserIssues(page) {
  const issues = [];
  await checkExports(page, '102', issues);
  if (issues.length) return issues;
  try {
    const orders = page.locator('#orders tbody input[type=checkbox]');
    await orders.first().check();
    await orders.last().uncheck();
  } catch (error) {
    return [
      `could not change the selected order — ${error.message.split('\n')[0]}`,
    ];
  }
  await checkExports(page, '101', issues);
  return issues;
}
