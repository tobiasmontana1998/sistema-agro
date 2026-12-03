-- Un lote puede tener varios híbridos/variedades en la misma campaña, cada uno
-- con su superficie, densidad objetivo y plantas logradas.
create table if not exists lote_hibridos (
  id                uuid primary key default gen_random_uuid(),
  lote_id           text not null,
  campania_id       uuid not null references campanias(id),
  hibrido           text not null,
  hectareas         numeric,
  fecha_siembra     date,
  densidad_objetivo numeric,   -- semillas/ha
  plantas_logradas  numeric,   -- plantas/ha
  fecha_recuento    date,
  observaciones     text,
  orden             int not null default 0,
  created_at        timestamptz not null default now()
);

alter table lote_hibridos enable row level security;
drop policy if exists "auth_all" on lote_hibridos;
create policy "auth_all" on lote_hibridos for all to authenticated using (true) with check (true);

-- Si ya se había cargado un híbrido en los datos de la campaña, se pasa acá
do $$
begin
  if exists (select 1 from information_schema.tables where table_name = 'lote_campania') then
    insert into lote_hibridos (lote_id, campania_id, hibrido, fecha_siembra, densidad_objetivo, plantas_logradas, fecha_recuento)
    select lc.lote_id, lc.campania_id, lc.hibrido, lc.fecha_siembra, lc.densidad_objetivo, lc.plantas_logradas, lc.fecha_recuento
      from lote_campania lc
     where coalesce(lc.hibrido, '') <> ''
       and not exists (select 1 from lote_hibridos h where h.lote_id = lc.lote_id and h.campania_id = lc.campania_id);
  end if;
end $$;
