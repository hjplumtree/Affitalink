-- Staging is an explicit export choice. Existing review flags retain their meaning.
alter table public.coupon_snapshots add column staged boolean not null default false;
