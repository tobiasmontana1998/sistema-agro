-- Estimación del N-nitrato 0-60 cm a partir de la muestra 0-20 cm
-- (INTA Anguil: 0-60 ≈ 2,35 × 0-20 en kg/ha) y densidad aparente del suelo.
alter table lote_campania add column if not exists factor_0_60       numeric;  -- default 2,35
alter table lote_campania add column if not exists densidad_aparente numeric;  -- default 1,2
