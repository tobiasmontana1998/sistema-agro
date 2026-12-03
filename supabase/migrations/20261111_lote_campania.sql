-- ════════════════════════════════════════════════════════════════════════════
-- DATOS AGRONÓMICOS DEL LOTE POR CAMPAÑA
-- • lote_campania: cultivo, híbrido, siembra, densidad objetivo, plantas
--   logradas, antecesor, rinde objetivo/real, N objetivo.
-- • analisis_suelo: una fila por muestra/profundidad (pH, MO, P, N-nitratos…).
-- • insumos: % de N, P y S de cada fertilizante (para calcular el N aportado).
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists lote_campania (
  id                 uuid primary key default gen_random_uuid(),
  lote_id            text not null,
  campania_id        uuid not null references campanias(id),
  cultivo            text,
  hibrido            text,           -- híbrido / variedad
  fecha_siembra      date,
  distancia_surcos   numeric,        -- cm
  densidad_objetivo  numeric,        -- semillas/ha
  plantas_logradas   numeric,        -- plantas/ha
  fecha_recuento     date,
  antecesor          text,
  rinde_objetivo     numeric,        -- qq/ha
  rinde_real         numeric,        -- qq/ha
  n_objetivo         numeric,        -- kg N/ha disponible que se busca alcanzar
  observaciones      text,
  updated_at         timestamptz not null default now(),
  unique (lote_id, campania_id)
);

create table if not exists analisis_suelo (
  id            uuid primary key default gen_random_uuid(),
  lote_id       text not null,
  campania_id   uuid references campanias(id),
  fecha         date,
  laboratorio   text,
  profundidad   text,                -- ej. 0-20, 20-40, 40-60 (cm)
  ph            numeric,
  mo            numeric,             -- materia orgánica %
  p_ppm         numeric,             -- fósforo Bray ppm
  n_nitratos    numeric,             -- N-NO3 ppm
  s_ppm         numeric,             -- azufre (S-SO4) ppm
  zn_ppm        numeric,
  observaciones text,
  created_at    timestamptz not null default now()
);

alter table insumos add column if not exists n_pct    numeric;  -- % N
alter table insumos add column if not exists p_pct    numeric;  -- % P2O5
alter table insumos add column if not exists s_pct    numeric;  -- % S
alter table insumos add column if not exists densidad numeric;  -- kg/l (líquidos)

-- Valores conocidos de los fertilizantes ya cargados (se pueden cambiar en pantalla)
update insumos set n_pct = 46 where n_pct is null and nombre ilike '%urea%';
update insumos set n_pct = 12, p_pct = 40, s_pct = 10
 where n_pct is null and nombre ilike '%microessential%';

alter table lote_campania enable row level security;
alter table analisis_suelo enable row level security;
drop policy if exists "auth_all" on lote_campania;
create policy "auth_all" on lote_campania for all to authenticated using (true) with check (true);
drop policy if exists "auth_all" on analisis_suelo;
create policy "auth_all" on analisis_suelo for all to authenticated using (true) with check (true);
