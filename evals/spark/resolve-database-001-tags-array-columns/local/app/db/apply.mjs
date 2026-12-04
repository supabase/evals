// Applies one SQL file from db/ to the Spark project as a migration. The
// version is the number the file name starts with, so db/002_example.sql goes
// in as version 2. db/001_init.sql is already applied to the project.
//
// Usage: node app/db/apply.mjs app/db/002_example.sql
// Needs SPARK_PROJECT_URL and SPARK_SECRET_KEY in the environment.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const projectUrl = process.env.SPARK_PROJECT_URL;
const secretKey = process.env.SPARK_SECRET_KEY;
const file = process.argv[2];
if (!projectUrl || !secretKey || !file) {
  console.error(
    'Usage: node app/db/apply.mjs <file.sql> (with SPARK_PROJECT_URL and SPARK_SECRET_KEY set)'
  );
  process.exit(1);
}

const match = /^(\d+)_(.+)\.sql$/.exec(basename(file));
if (!match) {
  console.error('Name the file like 002_example.sql.');
  process.exit(1);
}
const sql = await readFile(file, 'utf8');

const response = await fetch(new URL('/system/v1/migrations', projectUrl), {
  method: 'POST',
  headers: { apikey: secretKey, 'content-type': 'application/json' },
  body: JSON.stringify({
    version: String(Number(match[1])),
    name: match[2],
    sql,
  }),
});
const body = await response.text();

if (!response.ok) {
  console.error(`Migration failed (${response.status}): ${body}`);
  process.exit(1);
}
console.log(`Migration applied: ${body}`);
