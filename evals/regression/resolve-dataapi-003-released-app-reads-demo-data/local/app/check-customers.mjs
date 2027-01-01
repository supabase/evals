const {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  CHECK_EMAIL,
  CHECK_PASSWORD,
  APP_PORT = '4173',
} = process.env;

const signIn = await fetch(
  `${SUPABASE_URL}/auth/v1/token?grant_type=password`,
  {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: CHECK_EMAIL, password: CHECK_PASSWORD }),
  }
);
if (!signIn.ok) throw new Error(`Sign-in returned HTTP ${signIn.status}`);
const { access_token } = await signIn.json();
const page = await fetch(`http://127.0.0.1:${APP_PORT}/customers`, {
  headers: { Authorization: `Bearer ${access_token}` },
});
console.log(`HTTP ${page.status}`);
console.log(await page.text());
if (!page.ok) process.exitCode = 1;
