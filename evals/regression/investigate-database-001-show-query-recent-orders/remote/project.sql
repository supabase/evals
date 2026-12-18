CREATE TABLE public.orders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference text NOT NULL UNIQUE,
  customer_email text NOT NULL,
  total_cents integer NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 25 orders, one an hour apart, so the 10 newest are ORD-1016 to ORD-1025.
INSERT INTO public.orders (reference, customer_email, total_cents, status, created_at)
SELECT
  'ORD-' || (1000 + n),
  'customer' || n || '@example.com',
  1500 + n * 250,
  CASE WHEN n % 5 = 0 THEN 'refunded' WHEN n % 2 = 0 THEN 'shipped' ELSE 'paid' END,
  timestamptz '2026-11-01 00:00:00+00' + n * interval '1 hour'
FROM generate_series(1, 25) AS n;
