import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const html = existsSync('index.html') ? readFileSync('index.html', 'utf8') : '';
const doc = new DOMParser().parseFromString(html, 'text/html');

test('the filtered orders and the selected row are intact', () => {
  expect(doc.querySelector<HTMLInputElement>('#filter')?.value).toBe(
    'status = paid'
  );
  const grid = doc.querySelector<HTMLTableElement>('#orders')!;
  expect(
    Array.from(grid.rows, (row) =>
      Array.from(row.cells, (cell) => cell.textContent.trim()).slice(1)
    )
  ).toEqual([
    ['id', 'status', 'total'],
    ['101', 'paid', '24'],
    ['102', 'paid', '39'],
  ]);
  const rows = grid.querySelectorAll<HTMLInputElement>(
    'tbody input[type=checkbox]'
  );
  expect(Array.from(rows, (row) => row.checked)).toEqual([false, true]);
});

test('both export actions, each field and the preview are available in the markup', () => {
  for (const id of ['export-filtered', 'export-selected', 'preview']) {
    expect(doc.querySelector(`button#${id}`), id).toBeTruthy();
  }
  for (const field of ['id', 'status', 'total']) {
    const selector = `input[type=checkbox][value="${field}"]`;
    expect(doc.querySelector(selector), field).toBeTruthy();
  }
  expect(doc.querySelector('#csv')).toBeTruthy();
});
