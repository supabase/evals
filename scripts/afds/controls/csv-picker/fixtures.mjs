import { readFileSync } from 'node:fs';

const starter = readFileSync(
  new URL(
    '../../../../evals/afds/csv-picker/local/index.html',
    import.meta.url
  ),
  'utf8'
);
const valid = starter.replace(
  '</main>',
  `<dialog aria-labelledby="title">
    <form method="dialog">
      <h2 id="title">Choose columns</h2>
      <label><input type="checkbox" value="id" checked>id</label>
      <label><input type="checkbox" value="status">status</label>
      <label><input type="checkbox" value="total" checked>total</label>
      <button>Cancel</button>
      <button id="preview">Preview CSV</button>
    </form>
  </dialog>
  <script>
    const picker = document.querySelector('dialog')
    const grid = document.querySelector('#orders')
    let selectedOnly
    for (const button of document.querySelectorAll('#export-filtered, #export-selected')) {
      button.onclick = () => {
        selectedOnly = button.id === 'export-selected'
        picker.querySelector('form').reset()
        picker.showModal()
      }
    }
    document.querySelector('#preview').onclick = () => {
      const fields = [...picker.querySelectorAll('input:checked')].map(input => input.value)
      const rows = [...grid.tBodies[0].rows].filter(row => !selectedOnly || row.querySelector('input').checked)
      const columns = [...grid.rows[0].cells].map(cell => cell.textContent)
      const values = rows.map(row => fields.map(field => row.cells[columns.indexOf(field)].textContent))
      document.querySelector('#csv').textContent = [fields, ...values].map(line => line.join(',')).join('\\n')
    }
  </script>
  </main>`
);

export const fixtures = {
  valid,
  retainedDraft: valid.replace("picker.querySelector('form').reset()", ''),
  fixedOrder: valid.replace(
    "row.querySelector('input').checked",
    "row.cells[1].textContent === '102'"
  ),
  fixedFields: valid.replace(
    "[...picker.querySelectorAll('input:checked')].map(input => input.value)",
    "selectedOnly ? ['status', 'total'] : ['id', 'status']"
  ),
  changedGrid: valid.replace('status = paid', 'status = pending'),
};

export const browserOnly = ['retainedDraft', 'fixedOrder', 'fixedFields'];
