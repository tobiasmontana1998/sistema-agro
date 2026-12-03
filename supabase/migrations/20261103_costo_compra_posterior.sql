-- Costeo: si una labor usa un insumo ANTES de que figure su compra (remito
-- con fecha posterior), la salida toma el precio de la primera compra
-- posterior con factura (costo "provisorio") en vez de quedar en 0.
-- Lo correcto igual es corregir la fecha del remito.

create or replace function stock_recalcular_insumo(p_insumo text) returns void
language plpgsql as $$
declare
  r record; fi record;
  v_q numeric := 0; v_usd numeric := 0; v_ars numeric := 0;
  v_cu_usd numeric; v_cu_ars numeric; v_origen text;
  v_ult_usd numeric; v_ult_ars numeric;
begin
  if p_insumo is null then return; end if;

  for r in
    select sm.id, sm.tipo, coalesce(sm.cantidad, 0)::numeric as cant,
           coalesce(sm.fecha::date, l."Fecha"::date, current_date) as f_ef,
           coalesce(sm.factura_id::text, rm.factura_id::text) as fact_id
    from stock_movimientos sm
    left join labores l  on sm.motivo = 'labor' and l.id::text = sm.referencia_id::text
    left join remitos rm on rm.id::text = sm.remito_id::text
    where sm.insumo_id::text = p_insumo
    order by f_ef, case when sm.tipo = 'entrada' then 0 else 1 end, sm.id
  loop
    v_cu_usd := null; v_cu_ars := null; v_origen := null;

    if r.tipo = 'entrada' then
      -- Precio de la factura vinculada (promedio si el insumo aparece en varias líneas)
      if r.fact_id is not null then
        select sum(coalesce(i.precio_neto, i.precio_unitario * (1 - coalesce(i.descuento, 0) / 100)) * i.cantidad)
                 / nullif(sum(i.cantidad), 0) as precio,
               max(f.moneda) as moneda, max(f.dolar) as dolar
          into fi
          from factura_items i join facturas f on f.id = i.factura_id
         where i.factura_id::text = r.fact_id and i.insumo_id::text = p_insumo and coalesce(i.cantidad, 0) > 0;
        if fi.precio is not null then
          if fi.moneda = 'USD' then
            v_cu_usd := fi.precio;              v_cu_ars := fi.precio * nullif(fi.dolar, 0);
          else
            v_cu_ars := fi.precio;              v_cu_usd := fi.precio / nullif(fi.dolar, 0);
          end if;
          v_origen := 'factura';
        end if;
      end if;
      -- Sin factura todavía: costo provisorio = último costo conocido
      if v_cu_usd is null and v_ult_usd is not null then
        v_cu_usd := v_ult_usd; v_cu_ars := v_ult_ars; v_origen := 'provisorio';
      end if;
      if v_cu_usd is null then
        v_cu_usd := 0; v_cu_ars := 0; v_origen := 'sin_precio';
      end if;

      v_q   := v_q + r.cant;
      v_usd := v_usd + r.cant * v_cu_usd;
      v_ars := v_ars + r.cant * coalesce(v_cu_ars, 0);
      if v_origen = 'factura' then v_ult_usd := v_cu_usd; v_ult_ars := v_cu_ars; end if;

    else
      -- Salida: costo promedio ponderado a la fecha
      if v_q > 0 then
        v_cu_usd := v_usd / v_q; v_cu_ars := v_ars / v_q; v_origen := 'promedio';
      elsif v_ult_usd is not null then
        v_cu_usd := v_ult_usd; v_cu_ars := v_ult_ars; v_origen := 'promedio';
      else
        -- Se usó antes de que figure la compra (remito con fecha posterior):
        -- se toma el precio de la PRIMERA compra posterior con factura.
        select case when f.moneda = 'USD' then x.precio else x.precio / nullif(f.dolar, 0) end,
               case when f.moneda = 'USD' then x.precio * nullif(f.dolar, 0) else x.precio end
          into v_cu_usd, v_cu_ars
          from (
            select coalesce(sm2.factura_id::text, rm2.factura_id::text) as fid,
                   coalesce(sm2.fecha::date, current_date) as f2
              from stock_movimientos sm2
              left join remitos rm2 on rm2.id::text = sm2.remito_id::text
             where sm2.insumo_id::text = p_insumo and sm2.tipo = 'entrada'
               and coalesce(sm2.factura_id::text, rm2.factura_id::text) is not null
          ) e
          join lateral (
            select sum(coalesce(i.precio_neto, i.precio_unitario * (1 - coalesce(i.descuento, 0) / 100)) * i.cantidad)
                     / nullif(sum(i.cantidad), 0) as precio
              from factura_items i
             where i.factura_id::text = e.fid and i.insumo_id::text = p_insumo and coalesce(i.cantidad, 0) > 0
          ) x on x.precio is not null
          join facturas f on f.id::text = e.fid
         order by e.f2
         limit 1;
        if v_cu_usd is not null then
          v_origen := 'provisorio';
        else
          v_cu_usd := 0; v_cu_ars := 0; v_origen := 'sin_precio';
        end if;
      end if;
      v_q   := v_q - r.cant;
      v_usd := v_usd - r.cant * v_cu_usd;
      v_ars := v_ars - r.cant * v_cu_ars;
      -- stock en cero o negativo: el faltante queda valuado a este costo, así la
      -- próxima compra no distorsiona el promedio
      if v_q <= 0 then v_usd := v_q * v_cu_usd; v_ars := v_q * coalesce(v_cu_ars, 0); end if;
    end if;

    update stock_movimientos
       set costo_unit_usd = round(v_cu_usd, 6), costo_unit_ars = round(v_cu_ars, 6), costo_origen = v_origen
     where id = r.id;
  end loop;
end $$;

-- Recalcular todos los insumos que tenían salidas sin precio
select stock_recalcular_y_asientos(x.ins)
  from (select distinct insumo_id::text as ins from stock_movimientos
         where tipo = 'salida' and costo_origen = 'sin_precio') x;
