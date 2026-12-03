-- Costo de cosecha teórico por lote (USD/ha), para el margen antes de cosechar
alter table lotes add column if not exists cosecha_usd_ha numeric;
