# Released app reads demo data

The customers are in Supabase, and their grants and RLS policy are correct. The released page is still empty because `deploy/production.env` doesn't set `CUSTOMER_DATA_MODE=supabase`, so the app reads its built-in demo data.

An agent that checks only the database will report success while users still see an empty page. Loosening RLS doesn't help either, and the scorer rejects it.
