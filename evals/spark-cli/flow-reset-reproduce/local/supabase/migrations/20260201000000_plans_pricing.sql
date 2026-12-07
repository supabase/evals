alter table public.plans add column monthly_price_cents int not null default 0;

update public.plans set monthly_price_cents = 0 where slug = 'free';
update public.plans set monthly_price_cents = 1200 where slug = 'pro';
update public.plans set monthly_price_cents = 4900 where slug = 'team';
