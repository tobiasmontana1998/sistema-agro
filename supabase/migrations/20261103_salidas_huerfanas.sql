-- ════════════════════════════════════════════════════════════════════════════
-- Salidas de stock "huérfanas": movimientos de labor cuya labor ya no existe
-- (se borró la labor y quedó la salida) o que nunca quedaron enganchadas a una.
-- Restan stock sin corresponder a nada real.
-- ════════════════════════════════════════════════════════════════════════════

-- 1) VER cuáles son (correr esto solo primero si querés revisarlas)
--   select sm.id, i.nombre, sm.cantidad, sm.fecha, sm.referencia_id, sm.observaciones
--     from stock_movimientos sm join insumos i on i.id = sm.insumo_id
--    where sm.tipo = 'salida' and sm.motivo = 'labor'
--      and not exists (select 1 from labores l where l.id::text = sm.referencia_id::text)
--    order by i.nombre;

-- 2) BORRARLAS y recalcular el costo de esos insumos
do $$
declare v_ins text[];
begin
  select array_agg(distinct sm.insumo_id::text) into v_ins
    from stock_movimientos sm
   where sm.tipo = 'salida' and sm.motivo = 'labor'
     and not exists (select 1 from labores l where l.id::text = sm.referencia_id::text);

  delete from stock_movimientos sm
   where sm.tipo = 'salida' and sm.motivo = 'labor'
     and not exists (select 1 from labores l where l.id::text = sm.referencia_id::text);

  if v_ins is not null then
    perform stock_recalcular_y_asientos(x) from unnest(v_ins) x;
  end if;
end $$;

-- 3) Que no vuelva a pasar: al borrar una labor se borran sus salidas de stock
create or replace function trg_labor_borra_salidas() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from stock_movimientos
   where motivo = 'labor' and tipo = 'salida' and referencia_id::text = old.id::text;
  return old;
end $$;
drop trigger if exists labor_borra_salidas on labores;
create trigger labor_borra_salidas before delete on labores
  for each row execute function trg_labor_borra_salidas();
