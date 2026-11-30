alter table public.pos_products
  add column if not exists barcode_format text not null default 'CODE128';
