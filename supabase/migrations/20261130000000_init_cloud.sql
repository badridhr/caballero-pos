create table if not exists public.pos_products (
  id uuid primary key,
  owner_id uuid not null,
  local_id bigint,
  name text not null,
  sku text,
  barcode text,
  barcode_format text default 'CODE128',
  category text default 'General',
  cost numeric default 0,
  price numeric not null,
  stock bigint default 0,
  min_stock bigint default 0,
  brand text default '',
  description text default '',
  image text default '',
  variants jsonb default '[]'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.pos_categories (
  id uuid primary key,
  owner_id uuid not null,
  local_id bigint,
  name text not null,
  image text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.pos_sales (
  id uuid primary key,
  owner_id uuid not null,
  local_id bigint,
  receipt text,
  subtotal numeric default 0,
  discount numeric default 0,
  tax numeric default 0,
  total numeric default 0,
  payment text,
  received numeric default 0,
  change_due numeric default 0,
  status text default 'completed',
  items jsonb default '[]'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.pos_movements (
  id uuid primary key,
  owner_id uuid not null,
  local_id bigint,
  product_id bigint,
  name text,
  delta bigint default 0,
  reason text,
  created_at timestamptz default now()
);

create table if not exists public.pos_settings (
  id uuid primary key,
  owner_id uuid not null,
  key text not null,
  value text not null default '',
  updated_at timestamptz default now(),
  unique (owner_id, key)
);

create table if not exists public.pos_actions (
  id uuid primary key,
  owner_id uuid not null,
  local_id bigint,
  username text,
  action text,
  created_at timestamptz default now()
);

create table if not exists public.pos_label_prints (
  id uuid primary key,
  owner_id uuid not null,
  local_id bigint,
  product_id bigint,
  product_name text,
  barcode text,
  barcode_format text default 'CODE128',
  payload jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

alter table public.pos_products enable row level security;
alter table public.pos_categories enable row level security;
alter table public.pos_sales enable row level security;
alter table public.pos_movements enable row level security;
alter table public.pos_settings enable row level security;
alter table public.pos_actions enable row level security;
alter table public.pos_label_prints enable row level security;

drop policy if exists "pos_products_owner" on public.pos_products;
create policy "pos_products_owner" on public.pos_products
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "pos_categories_owner" on public.pos_categories;
create policy "pos_categories_owner" on public.pos_categories
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "pos_sales_owner" on public.pos_sales;
create policy "pos_sales_owner" on public.pos_sales
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "pos_movements_owner" on public.pos_movements;
create policy "pos_movements_owner" on public.pos_movements
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "pos_settings_owner" on public.pos_settings;
create policy "pos_settings_owner" on public.pos_settings
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "pos_actions_owner" on public.pos_actions;
create policy "pos_actions_owner" on public.pos_actions
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "pos_label_prints_owner" on public.pos_label_prints;
create policy "pos_label_prints_owner" on public.pos_label_prints
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

grant select, insert, update, delete on table
  public.pos_products,
  public.pos_categories,
  public.pos_sales,
  public.pos_movements,
  public.pos_settings,
  public.pos_actions,
  public.pos_label_prints
  to anon, authenticated;
