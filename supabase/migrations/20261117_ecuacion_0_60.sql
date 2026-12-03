-- Estimación del N-nitrato 0-60 cm desde la muestra 0-20 cm con una ecuación
-- lineal:  N 0-60 (kg/ha) = ordenada + factor × N 0-20 (kg/ha)
-- Por defecto Melchiori y Barbagelata (INTA Paraná, Entre Ríos): 13,5 + 1,85 × N 0-20.
alter table lote_campania add column if not exists factor_0_60       numeric;
alter table lote_campania add column if not exists densidad_aparente numeric;
alter table lote_campania add column if not exists ordenada_0_60     numeric;
