create table if not exists public.pos_products (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_id integer not null,
  name text not null,
  sku text,
  barcode text,
  barcode_format text not null default 'CODE128',
  category text not null default 'Général',
  cost numeric(12,2) not null default 0,
  price numeric(12,2) not null default 0,
  stock integer not null default 0,
  min_stock integer not null default 0,
  brand text not null default '',
  description text not null default '',
  variants jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists pos_products_owner_updated_idx
  on public.pos_products(owner_id, updated_at);

alter table public.pos_products enable row level security;
revoke all on table public.pos_products from anon, authenticated;
grant select, insert, update, delete on table public.pos_products to authenticated;

drop policy if exists pos_products_owner_all on public.pos_products;
create policy pos_products_owner_all
  on public.pos_products
  for all
  to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
