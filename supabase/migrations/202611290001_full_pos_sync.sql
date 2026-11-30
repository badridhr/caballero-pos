-- CABALLERO POS — Synchronisation cloud complète (produits + photos, catégories, ventes, stock, paramètres, journal, étiquettes)

alter table public.pos_products
  add column if not exists image text not null default '';

create table if not exists public.pos_categories (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_id integer not null,
  name text not null,
  image text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.pos_sales (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_id integer not null,
  receipt text not null,
  created_at timestamptz not null default now(),
  subtotal numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  tax numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  payment text not null default 'Espèces',
  received numeric(12,2) not null default 0,
  change_due numeric(12,2) not null default 0,
  status text not null default 'completed',
  items jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.pos_movements (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_id integer not null,
  product_id integer,
  name text not null default '',
  delta integer not null default 0,
  reason text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.pos_settings (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  value text not null default '',
  updated_at timestamptz not null default now(),
  unique(owner_id, key)
);

create table if not exists public.pos_actions (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_id integer not null,
  username text not null default '',
  action text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.pos_label_prints (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_id integer not null,
  product_id integer,
  product_name text not null default '',
  barcode text not null default '',
  barcode_format text not null default 'CODE128',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- RLS & permissions identiques à pos_products
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'pos_categories',
    'pos_sales',
    'pos_movements',
    'pos_settings',
    'pos_actions',
    'pos_label_prints'
  ] loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('revoke all on table public.%I from anon, authenticated;', tbl);
    execute format('grant select, insert, update, delete on table public.%I to authenticated;', tbl);
    execute format('drop policy if exists %I_owner_all on public.%I;', tbl, tbl);
    execute format('create policy %I_owner_all on public.%I for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));', tbl, tbl);
  end loop;
end $$;

