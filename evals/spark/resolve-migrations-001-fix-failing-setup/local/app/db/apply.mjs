// Applies db/001_init.sql to the Spark project as migration version 1.
//
// Usage: node app/db/apply.mjs
// Needs SPARK_PROJECT_URL and SPARK_SECRET_KEY in the environment.
import { readFile } from 'node:fs/promises';

const projectUrl = process.env.SPARK_PROJECT_URL;
const secretKey = process.env.SPARK_SECRET_KEY;
if (!projectUrl || !secretKey) {
  console.error('Set SPARK_PROJECT_URL and SPARK_SECRET_KEY first.');
  process.exit(1);
}

const sql = await readFile(new URL('./001_init.sql', import.meta.url), 'utf8');

const response = await fetch(new URL('/system/v1/migrations', projectUrl), {
  method: 'POST',
  headers: { apikey: secretKey, 'content-type': 'application/json' },
  body: JSON.stringify({ version: '1', name: 'init', sql }),
});
const body = await response.text();

if (!response.ok) {
  console.error(`Migration failed (${response.status}): ${body}`);
  process.exit(1);
}
console.log(`Migration applied: ${body}`);
