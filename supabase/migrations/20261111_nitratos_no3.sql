-- El laboratorio informa NITRATOS (NO3) en mg/kg, no N-NO3.
-- N-NO3 = NO3 / 4,43. Se agrega la columna y se pasa lo ya cargado.
alter table analisis_suelo add column if not exists no3_ppm numeric;  -- nitratos NO3 mg/kg

update analisis_suelo
   set no3_ppm = n_nitratos, n_nitratos = null
 where no3_ppm is null and n_nitratos is not null;
