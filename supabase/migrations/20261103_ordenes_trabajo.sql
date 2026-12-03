-- ════════════════════════════════════════════════════════════════════════════
-- ÓRDENES DE TRABAJO (pulverización, siembra, fertilización…)
-- Se arma la orden con lote, contratista, insumos y dosis por ha; se manda al
-- contratista (PDF / WhatsApp) y, cuando la hace, se marca como realizada:
-- ahí se crea la labor con sus insumos (salida de stock) y queda vinculada.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists ordenes_trabajo (
  id             uuid primary key default gen_random_uuid(),
  numero         serial,
  fecha          date not null default current_date,  -- emisión
  fecha_prevista date,
  tipo           text not null,                        -- Pulverización, Siembra, Fertilización…
  lote_id        text,
  campania_id    uuid references campanias(id),
  cultivo        text,
  hectareas      numeric,
  contratista_id text,                                 -- proveedores.id
  volumen_caldo  numeric,                              -- l/ha (pulverización)
  indicaciones   text,
  estado         text not null default 'pendiente'
                 check (estado in ('pendiente', 'enviada', 'realizada', 'anulada')),
  labor_id       text,                                 -- labor creada al marcarla realizada
  created_at     timestamptz not null default now()
);

create table if not exists ordenes_trabajo_items (
  id         uuid primary key default gen_random_uuid(),
  orden_id   uuid not null references ordenes_trabajo(id) on delete cascade,
  insumo_id  text not null,
  dosis_ha   numeric,           -- en la unidad del insumo, por hectárea
  cantidad   numeric,           -- total = dosis × ha
  orden      int not null default 0
);

alter table ordenes_trabajo enable row level security;
alter table ordenes_trabajo_items enable row level security;
drop policy if exists "auth_all" on ordenes_trabajo;
create policy "auth_all" on ordenes_trabajo for all to authenticated using (true) with check (true);
drop policy if exists "auth_all" on ordenes_trabajo_items;
create policy "auth_all" on ordenes_trabajo_items for all to authenticated using (true) with check (true);
