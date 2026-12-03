"use client";

// ════════════════════════════════════════════════════════════════════════════
// DATOS DEL LOTE EN UNA CAMPAÑA
// • Cultivo: antecesor, surcos, rindes, N objetivo.
// • Híbridos sembrados: uno o varios por lote, cada uno con su superficie,
//   densidad objetivo y plantas logradas (logro de implantación).
// • Análisis de suelo: una fila por profundidad (pH, MO, P, N-nitratos, S, Zn).
// • Nitrógeno alcanzado = N del suelo (nitratos) + N de los fertilizantes que
//   se aplicaron en las labores de esta campaña.
// ════════════════════════════════════════════════════════════════════════════

import { useEffect, useMemo, useState } from "react";
import { createBrowserClient } from "@supabase/ssr";

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

const DA_DEF = 1.2;      // densidad aparente del suelo (g/cm³) por defecto
// N-NO3 0-60 (kg/ha) = ORDENADA + FACTOR × N-NO3 0-20 (kg/ha)
// Melchiori y Barbagelata (INTA Paraná, 2002), para suelos de Entre Ríos.
const FACTOR_DEF = 1.85;
const ORDENADA_DEF = 13.5;
const fmt = (n: number, dec = 0) => (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: dec });
const num = (v: any) => (v === "" || v == null || isNaN(Number(v)) ? null : Number(v));
// Plantas o semillas por ha: si ponen "62" quieren decir 62.000
const porHa = (v: any) => { const n = num(v); return n == null ? null : n > 0 && n < 1000 ? n * 1000 : n; };

// espesor en cm a partir de "0-20", "20-40", "0 a 60"…
const espesor = (prof?: string | null) => {
  const m = String(prof || "").match(/(\d+)\s*(?:-|a|–)\s*(\d+)/);
  return m ? Math.max(Number(m[2]) - Number(m[1]), 0) : null;
};
// kg de producto según la unidad del insumo
const aKg = (cant: number, ins: any) => {
  const u = String(ins?.unidad || "").toLowerCase();
  if (u.startsWith("tonel") || u === "tn" || u === "t") return cant * 1000;
  if (u.startsWith("litro") || u === "l" || u === "lt") return cant * (Number(ins?.densidad) || 1);
  return cant; // kg
};
const esFertilizante = (ins: any) =>
  /fertiliz/i.test(`${ins?.categoria || ""} ${ins?.subcategoria || ""}`) || ins?.n_pct != null;

type Datos = {
  cultivo: string; distancia_surcos: string; antecesor: string; rinde_objetivo: string; rinde_real: string;
  n_objetivo: string; observaciones: string; factor_0_60: string; densidad_aparente: string; ordenada_0_60: string;
};
const VACIO: Datos = {
  cultivo: "", distancia_surcos: "", antecesor: "", rinde_objetivo: "", rinde_real: "", n_objetivo: "", observaciones: "",
  factor_0_60: "", densidad_aparente: "", ordenada_0_60: "",
};
type Hibrido = {
  id?: string; key: string; hibrido: string; hectareas: string; fecha_siembra: string; densidad_objetivo: string;
  plantas_logradas: string; fecha_recuento: string; sucio?: boolean;
};
const SEM_POR_BOLSA = 80000; // bolsa de maíz

// Listas fijas para que todos los lotes queden escritos igual
const CULTIVOS = [
  "Maíz temprano", "Maíz tardío", "Maíz 2da", "Soja 1ra", "Soja 2da",
  "Trigo", "Trigo / Soja 2da", "Trigo / Maíz 2da", "Cebada", "Cebada / Soja 2da",
  "Girasol", "Sorgo", "Colza", "Arveja", "Cultivo de servicio",
];
const ANTECESORES = [...CULTIVOS, "Pastura", "Campo natural", "Barbecho"];
const ANALISIS_VACIO = { fecha: "", laboratorio: "", profundidad: "0-20", ph: "", mo: "", p_ppm: "", no3_ppm: "", s_ppm: "", zn_ppm: "" };
// Nitratos (NO3) → N-nitrato: NO3 tiene 14/62 de N  →  N-NO3 = NO3 / 4,43
const NO3_A_N = 62 / 14;
const nNitrato = (a: any): number | null =>
  a?.no3_ppm != null ? Number(a.no3_ppm) / NO3_A_N : a?.n_nitratos != null ? Number(a.n_nitratos) : null;

export default function DatosCampaniaLote({ loteId, loteHa, cultivoLote, campaniaId, laboresIds }: {
  loteId: string; loteHa?: number | null; cultivoLote?: string | null; campaniaId: string; laboresIds: string[];
}) {
  const [cargando, setCargando] = useState(true);
  const [faltaSQL, setFaltaSQL] = useState(false);
  const [datos, setDatos] = useState<Datos>(VACIO);
  const [guardado, setGuardado] = useState<Datos>(VACIO);
  const [guardando, setGuardando] = useState(false);
  const [analisis, setAnalisis] = useState<any[]>([]);
  const [nuevoAn, setNuevoAn] = useState<any | null>(null);
  const [labores, setLabores] = useState<any[]>([]);
  const [salidas, setSalidas] = useState<any[]>([]);
  const [pctEdit, setPctEdit] = useState<Record<string, string>>({});
  const [recargar, setRecargar] = useState(0);
  const [hibridos, setHibridos] = useState<Hibrido[]>([]);
  const [faltaSQLHib, setFaltaSQLHib] = useState(false);
  const [semillas, setSemillas] = useState<{ nombre: string }[]>([]);
  useEffect(() => {
    supabase.from("insumos").select("nombre, categoria, subcategoria").then(({ data }) =>
      setSemillas((data || []).filter((i: any) => /semilla/i.test(`${i.categoria} ${i.subcategoria}`))));
  }, []);

  const laboresKey = laboresIds.join(",");

  useEffect(() => {
    const cargar = async () => {
      setCargando(true);
      const [lc, an, labs, hib] = await Promise.all([
        supabase.from("lote_campania").select("*").eq("lote_id", loteId).eq("campania_id", campaniaId).maybeSingle(),
        supabase.from("analisis_suelo").select("*").eq("lote_id", loteId).eq("campania_id", campaniaId).order("fecha").order("profundidad"),
        laboresIds.length
          ? supabase.from("labores").select("id, Fecha, Tipo, hectareas").in("id", laboresIds)
          : Promise.resolve({ data: [] as any[] }),
        supabase.from("lote_hibridos").select("*").eq("lote_id", loteId).eq("campania_id", campaniaId).order("orden").order("created_at"),
      ]);
      setFaltaSQLHib(!!hib.error);
      setHibridos((hib.data || []).map((h: any) => ({
        id: h.id, key: h.id, hibrido: h.hibrido || "", hectareas: h.hectareas != null ? String(h.hectareas) : "",
        fecha_siembra: h.fecha_siembra || "", densidad_objetivo: h.densidad_objetivo != null ? String(h.densidad_objetivo) : "",
        plantas_logradas: h.plantas_logradas != null ? String(h.plantas_logradas) : "", fecha_recuento: h.fecha_recuento || "",
      })));
      setFaltaSQL(!!lc.error && /lote_campania|relation|does not exist/i.test(lc.error.message));
      const d: Datos = { ...VACIO };
      if (lc.data) for (const k of Object.keys(VACIO) as (keyof Datos)[]) d[k] = lc.data[k] != null ? String(lc.data[k]) : "";
      setDatos(d);
      setGuardado(d);
      setAnalisis(an.data || []);
      setLabores(labs.data || []);
      if (laboresIds.length) {
        const { data: sm } = await supabase.from("stock_movimientos")
          .select("id, referencia_id, cantidad, insumo_id, insumos(id, nombre, unidad, categoria, subcategoria, n_pct, p_pct, s_pct, densidad)")
          .eq("tipo", "salida").eq("motivo", "labor").in("referencia_id", laboresIds);
        setSalidas(sm || []);
      } else setSalidas([]);
      setCargando(false);
    };
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loteId, campaniaId, laboresKey, recargar]);

  const laborDe = (id: string) => labores.find((l) => String(l.id) === String(id));

  // ── sugerencias desde la siembra ──
  const siembra = useMemo(() => labores.filter((l) => /siembra/i.test(l.Tipo || "")).sort((a, b) => String(a.Fecha).localeCompare(String(b.Fecha)))[0], [labores]);
  // Cada semilla usada en una labor de siembra = un híbrido sugerido
  const semillasSembradas = useMemo(() => salidas
    .filter((s) => /semilla/i.test(`${s.insumos?.categoria} ${s.insumos?.subcategoria}`))
    .map((s) => {
      const lab = laborDe(s.referencia_id);
      if (!lab || !/siembra/i.test(lab.Tipo || "")) return null;
      const ha = Number(lab.hectareas) || Number(loteHa) || 0;
      const esBolsa = /bolsa/i.test(String(s.insumos?.unidad || ""));
      return {
        hibrido: s.insumos?.nombre || "", fecha: lab.Fecha || "", ha,
        densidad: esBolsa && ha > 0 ? Math.round((Number(s.cantidad) * SEM_POR_BOLSA) / ha / 100) * 100 : null,
      };
    })
    .filter(Boolean) as { hibrido: string; fecha: string; ha: number; densidad: number | null }[],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [salidas, labores, loteHa]);
  const semillasFaltantes = semillasSembradas.filter((x) => !hibridos.some((h) => h.hibrido.trim().toLowerCase() === x.hibrido.trim().toLowerCase()));

  // ── nutrientes aplicados ──
  const fert = useMemo(() => salidas
    .filter((s) => esFertilizante(s.insumos))
    .map((s) => {
      const lab = laborDe(s.referencia_id);
      const ha = Number(lab?.hectareas) || Number(loteHa) || 0;
      const kgHa = ha > 0 ? aKg(Number(s.cantidad || 0), s.insumos) / ha : 0;
      const n = Number(s.insumos?.n_pct) || 0, p = Number(s.insumos?.p_pct) || 0, sp = Number(s.insumos?.s_pct) || 0;
      return { ...s, lab, ha, kgHa, nHa: kgHa * n / 100, pHa: kgHa * p / 100, sHa: kgHa * sp / 100 };
    })
    .sort((a, b) => String(a.lab?.Fecha || "").localeCompare(String(b.lab?.Fecha || ""))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [salidas, labores, loteHa]);
  const nFert = fert.reduce((a, f) => a + f.nHa, 0);
  const pFert = fert.reduce((a, f) => a + f.pHa, 0);
  const sFert = fert.reduce((a, f) => a + f.sHa, 0);
  const sinPct = [...new Map(fert.filter((f) => f.insumos?.n_pct == null).map((f) => [String(f.insumo_id), f.insumos])).values()];

  // ── N del suelo (nitratos) ──
  const DA = num(datos.densidad_aparente) || DA_DEF;
  const factor = num(datos.factor_0_60) ?? FACTOR_DEF;
  const ordenada = num(datos.ordenada_0_60) ?? ORDENADA_DEF;
  const nSueloFilas = analisis.filter((a) => nNitrato(a) != null && espesor(a.profundidad));
  const nMedido = nSueloFilas.reduce((acc, a) => acc + (nNitrato(a) || 0) * (espesor(a.profundidad) || 0) * DA * 0.1, 0);
  // Profundidad máxima muestreada (cm)
  const profMax = Math.max(0, ...nSueloFilas.map((a) => { const m = String(a.profundidad).match(/(\d+)\s*(?:-|a|–)\s*(\d+)/); return m ? Number(m[2]) : 0; }));
  // Si solo hay muestra de 0-20, se estima el perfil 0-60 con el factor
  const estimado = nSueloFilas.length > 0 && profMax <= 20 && factor > 0;
  const nSuelo = estimado ? ordenada + factor * nMedido : nMedido;
  const nTotal = nSuelo + nFert;
  const nObj = num(datos.n_objetivo);

  const cambiado = JSON.stringify(datos) !== JSON.stringify(guardado);
  const set = (k: keyof Datos, v: string) => setDatos((d) => ({ ...d, [k]: v }));

  const guardar = async () => {
    setGuardando(true);
    const payload: any = { lote_id: loteId, campania_id: campaniaId, updated_at: new Date().toISOString() };
    for (const k of Object.keys(VACIO) as (keyof Datos)[]) {
      const v = datos[k];
      payload[k] = ["cultivo", "hibrido", "antecesor", "observaciones"].includes(k) ? (v || null)
        : ["fecha_siembra", "fecha_recuento"].includes(k) ? (v || null) : num(v);
    }
    const { error } = await supabase.from("lote_campania").upsert(payload, { onConflict: "lote_id,campania_id" });
    setGuardando(false);
    if (error) { alert("Error: " + error.message); return; }
    setGuardado(datos);
  };

  const guardarAnalisis = async () => {
    if (!nuevoAn) return;
    const row: any = { lote_id: loteId, campania_id: campaniaId, fecha: nuevoAn.fecha || null, laboratorio: nuevoAn.laboratorio || null, profundidad: nuevoAn.profundidad || null };
    for (const k of ["ph", "mo", "p_ppm", "no3_ppm", "s_ppm", "zn_ppm"]) row[k] = num(nuevoAn[k]);
    row.n_nitratos = null;
    const { error } = nuevoAn.id
      ? await supabase.from("analisis_suelo").update(row).eq("id", nuevoAn.id)
      : await supabase.from("analisis_suelo").insert([row]);
    if (!error && nuevoAn.id) { setNuevoAn(null); setRecargar((n) => n + 1); return; }
    if (error) { alert("Error: " + error.message); return; }
    // deja el formulario listo para la siguiente profundidad de la misma muestra
    const prox = (() => { const e = String(nuevoAn.profundidad).match(/(\d+)\s*-\s*(\d+)/); if (!e) return ""; const a = Number(e[1]), b = Number(e[2]); return `${b}-${b + (b - a)}`; })();
    setNuevoAn({ ...ANALISIS_VACIO, fecha: nuevoAn.fecha, laboratorio: nuevoAn.laboratorio, profundidad: prox });
    setRecargar((n) => n + 1);
  };
  const borrarAnalisis = async (id: string) => {
    if (!confirm("¿Borrar este análisis?")) return;
    await supabase.from("analisis_suelo").delete().eq("id", id);
    setRecargar((n) => n + 1);
  };
  const guardarPct = async (insumoId: string) => {
    const v = num(pctEdit[insumoId]);
    if (v == null) return;
    const { error } = await supabase.from("insumos").update({ n_pct: v }).eq("id", insumoId);
    if (error) { alert("Error: " + error.message); return; }
    setPctEdit((p) => { const c = { ...p }; delete c[insumoId]; return c; });
    setRecargar((n) => n + 1);
  };

  // ── híbridos ──
  const setHib = (key: string, patch: Partial<Hibrido>) =>
    setHibridos((hs) => hs.map((h) => (h.key === key ? { ...h, ...patch, sucio: true } : h)));
  const agregarHibrido = (base?: Partial<Hibrido>) => setHibridos((hs) => [...hs, {
    key: `n${Date.now()}${Math.random()}`, hibrido: "", hectareas: "", fecha_siembra: "", densidad_objetivo: "",
    plantas_logradas: "", fecha_recuento: "", ...base, sucio: true,
  }]);
  const traerDeSiembras = () => semillasFaltantes.forEach((x) => agregarHibrido({
    hibrido: x.hibrido, hectareas: x.ha ? String(x.ha) : "", fecha_siembra: x.fecha, densidad_objetivo: x.densidad ? String(x.densidad) : "",
  }));
  const guardarHibridos = async () => {
    const sucios = hibridos.filter((h) => h.sucio);
    if (sucios.some((h) => !h.hibrido.trim())) { alert("Poné el nombre del híbrido en todas las filas."); return; }
    for (const h of sucios) {
      const row: any = {
        lote_id: loteId, campania_id: campaniaId, hibrido: h.hibrido.trim(), hectareas: num(h.hectareas),
        fecha_siembra: h.fecha_siembra || null, densidad_objetivo: porHa(h.densidad_objetivo),
        plantas_logradas: porHa(h.plantas_logradas), fecha_recuento: h.fecha_recuento || null, orden: hibridos.indexOf(h),
      };
      const { error } = h.id
        ? await supabase.from("lote_hibridos").update(row).eq("id", h.id)
        : await supabase.from("lote_hibridos").insert([row]);
      if (error) { alert(`Error en ${h.hibrido}: ${error.message}`); return; }
    }
    setRecargar((n) => n + 1);
  };
  const borrarHibrido = async (h: Hibrido) => {
    if (!confirm(`¿Quitar ${h.hibrido || "esta fila"}?`)) return;
    if (h.id) {
      const { error } = await supabase.from("lote_hibridos").delete().eq("id", h.id);
      if (error) { alert("Error: " + error.message); return; }
    }
    setHibridos((hs) => hs.filter((x) => x.key !== h.key));
  };
  const hayHibSucios = hibridos.some((h) => h.sucio);
  // promedios ponderados por superficie
  const pond = (campo: "densidad_objetivo" | "plantas_logradas") => {
    // Todos los híbridos que tengan el dato cuentan. Si todos tienen ha, se
    // pondera por superficie; si a alguno le faltan, promedio simple (antes el
    // que no tenía ha quedaba afuera).
    const filas = hibridos.filter((h) => porHa(h[campo]) != null);
    if (!filas.length) return null;
    const conHa = filas.every((h) => (num(h.hectareas) || 0) > 0);
    if (conHa) {
      const haTot = filas.reduce((a, h) => a + (num(h.hectareas) || 0), 0);
      return filas.reduce((a, h) => a + (porHa(h[campo]) || 0) * (num(h.hectareas) || 0), 0) / haTot;
    }
    return filas.reduce((a, h) => a + (porHa(h[campo]) || 0), 0) / filas.length;
  };
  const haHibridos = hibridos.reduce((a, h) => a + (num(h.hectareas) || 0), 0);
  const densProm = pond("densidad_objetivo"), plantasProm = pond("plantas_logradas");
  // Logro del lote = PROMEDIO del logro de cada híbrido (ponderado por sus ha;
  // si no tienen ha cargadas, promedio simple). Solo cuentan los que tienen
  // densidad objetivo y plantas logradas.
  const logroLote = (() => {
    const filas = hibridos
      .map((h) => ({ d: porHa(h.densidad_objetivo), pl: porHa(h.plantas_logradas), ha: num(h.hectareas) || 0 }))
      .filter((x) => x.d && x.pl != null)
      .map((x) => ({ logro: (x.pl! / x.d!) * 100, ha: x.ha }));
    if (!filas.length) return null;
    const haTot = filas.reduce((a, x) => a + x.ha, 0);
    return haTot > 0 && filas.every((x) => x.ha > 0)
      ? filas.reduce((a, x) => a + x.logro * x.ha, 0) / haTot
      : filas.reduce((a, x) => a + x.logro, 0) / filas.length;
  })();

  const inputCls = "w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400 mt-1";
  const lblCls = "text-[11px] font-semibold text-gray-400 uppercase tracking-wider";
  const card = "bg-white rounded-2xl border border-gray-100 p-5";

  if (cargando) return <div className={`${card} text-sm text-gray-400`}>Cargando datos de la campaña…</div>;
  if (faltaSQL) return (
    <div className={`${card} bg-amber-50 text-sm text-amber-800`}>
      ⚠️ Falta correr en Supabase el SQL <b>20261111_lote_campania.sql</b> para cargar los datos de la campaña.
    </div>
  );

  const colorLogro = (l: number) => (l >= 90 ? "text-emerald-700" : l >= 80 ? "text-amber-600" : "text-red-600");
  const campo = (k: keyof Datos, label: string, type = "text", ph = "") => (
    <div>
      <p className={lblCls}>{label}</p>
      <input type={type} value={datos[k]} onChange={(e) => set(k, e.target.value)} className={inputCls} placeholder={ph} />
    </div>
  );

  const lista = (k: keyof Datos, label: string, opciones: string[]) => (
    <div>
      <p className={lblCls}>{label}</p>
      <select value={datos[k]} onChange={(e) => set(k, e.target.value)} className={inputCls}>
        <option value="">Elegir…</option>
        {opciones.map((o) => <option key={o} value={o}>{o}</option>)}
        {datos[k] && !opciones.includes(datos[k]) && <option value={datos[k]}>{datos[k]} (cargado antes)</option>}
      </select>
    </div>
  );
  // Nombres de las semillas cargadas en Insumos, para elegir el híbrido sin escribirlo
  const opcionesHibrido = [...new Set(semillasSembradas.map((x) => x.hibrido).concat(semillas.map((x) => x.nombre)))].filter(Boolean).sort();

  return (
    <div className="space-y-4">
      <datalist id="lista-hibridos">{opcionesHibrido.map((o) => <option key={o} value={o} />)}</datalist>
      {/* ══ CULTIVO Y SIEMBRA ══ */}
      <div className={card}>
        <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
          <h2 className="font-bold text-gray-800">🌾 Cultivo</h2>
          {!datos.cultivo && cultivoLote && CULTIVOS.includes(cultivoLote) && (
            <button onClick={() => set("cultivo", cultivoLote)} className="text-xs font-semibold bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-lg hover:bg-emerald-100">
              Usar {cultivoLote}
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {lista("cultivo", "Cultivo", CULTIVOS)}
          {lista("antecesor", "Antecesor", ANTECESORES)}
          {campo("distancia_surcos", "Dist. entre surcos (cm)", "number", "52,5")}
          {campo("rinde_objetivo", "Rinde objetivo (qq/ha)", "number")}
          {campo("rinde_real", "Rinde real (qq/ha)", "number")}
          {campo("n_objetivo", "N objetivo (kg N/ha)", "number", "Ej: 160")}
        </div>
        <div className="mt-3">
          <p className={lblCls}>Observaciones</p>
          <textarea value={datos.observaciones} onChange={(e) => set("observaciones", e.target.value)} className={`${inputCls} h-16`} />
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button onClick={guardar} disabled={!cambiado || guardando}
            className={`px-4 py-2 rounded-xl text-sm font-semibold ${cambiado ? "bg-[#0f1f17] text-white hover:bg-[#1a3329]" : "bg-gray-100 text-gray-400"}`}>
            {guardando ? "Guardando…" : "💾 Guardar"}
          </button>
          {cambiado && <span className="text-xs text-amber-600">Hay cambios sin guardar</span>}
        </div>
      </div>

      {/* ══ HÍBRIDOS SEMBRADOS ══ */}
      <div className={card}>
        <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
          <h2 className="font-bold text-gray-800">🌱 Híbridos sembrados</h2>
          <div className="flex gap-2">
            {semillasFaltantes.length > 0 && (
              <button onClick={traerDeSiembras} className="text-xs font-semibold bg-emerald-50 text-emerald-700 px-3 py-2 rounded-xl hover:bg-emerald-100">
                Traer de las siembras ({semillasFaltantes.length})
              </button>
            )}
            <button onClick={() => agregarHibrido({ fecha_siembra: siembra?.Fecha || "" })} className="text-xs font-semibold bg-[#0f1f17] text-white px-3 py-2 rounded-xl">+ Híbrido</button>
          </div>
        </div>
        {faltaSQLHib ? (
          <p className="text-sm text-amber-700">⚠️ Falta correr en Supabase el SQL <b>20261111_lote_hibridos.sql</b>.</p>
        ) : hibridos.length === 0 ? (
          <p className="text-sm text-gray-400">Sin híbridos cargados. Agregá uno por cada material sembrado en el lote{semillasFaltantes.length ? ", o traelos de las labores de siembra" : ""}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[11px] text-gray-400 uppercase tracking-wider">
                <th className="py-2 pr-2">Híbrido / variedad</th><th className="py-2 pr-2">Ha</th><th className="py-2 pr-2">Siembra</th>
                <th className="py-2 pr-2">Densidad obj. (sem/ha)</th><th className="py-2 pr-2">Plantas logradas (pl/ha)</th>
                <th className="py-2 pr-2">Recuento</th><th className="py-2 pr-2 text-right">Logro</th><th></th>
              </tr></thead>
              <tbody>
                {hibridos.map((h) => {
                  const d = porHa(h.densidad_objetivo), pl = porHa(h.plantas_logradas);
                  const lg = d && pl ? (pl / d) * 100 : null;
                  const inp = "px-2 py-1.5 rounded-lg border border-gray-200 text-sm";
                  return (
                    <tr key={h.key} className={`border-t border-gray-50 ${h.sucio ? "bg-amber-50/40" : ""}`}>
                      <td className="py-1.5 pr-2"><input list="lista-hibridos" value={h.hibrido} onChange={(e) => setHib(h.key, { hibrido: e.target.value })} className={`${inp} w-44`} placeholder="Elegir o escribir" /></td>
                      <td className="py-1.5 pr-2"><input type="number" value={h.hectareas} onChange={(e) => setHib(h.key, { hectareas: e.target.value })} className={`${inp} w-20`} /></td>
                      <td className="py-1.5 pr-2"><input type="date" value={h.fecha_siembra} onChange={(e) => setHib(h.key, { fecha_siembra: e.target.value })} className={`${inp} w-36`} /></td>
                      <td className="py-1.5 pr-2"><input type="number" value={h.densidad_objetivo} onChange={(e) => setHib(h.key, { densidad_objetivo: e.target.value })}
                        onBlur={() => { const v = porHa(h.densidad_objetivo); if (v != null && String(v) !== h.densidad_objetivo) setHib(h.key, { densidad_objetivo: String(v) }); }}
                        className={`${inp} w-28`} placeholder="Ej: 80000" /></td>
                      <td className="py-1.5 pr-2"><input type="number" value={h.plantas_logradas} onChange={(e) => setHib(h.key, { plantas_logradas: e.target.value })}
                        onBlur={() => { const v = porHa(h.plantas_logradas); if (v != null && String(v) !== h.plantas_logradas) setHib(h.key, { plantas_logradas: String(v) }); }}
                        className={`${inp} w-28`} placeholder="Ej: 76000" /></td>
                      <td className="py-1.5 pr-2"><input type="date" value={h.fecha_recuento} onChange={(e) => setHib(h.key, { fecha_recuento: e.target.value })} className={`${inp} w-36`} /></td>
                      <td className="py-1.5 pr-2 text-right font-bold whitespace-nowrap">{lg != null ? <span className={colorLogro(lg)}>{fmt(lg, 1)}%</span> : <span className="text-gray-300">—</span>}</td>
                      <td className="py-1.5"><button onClick={() => borrarHibrido(h)} className="text-xs text-red-500">✕</button></td>
                    </tr>
                  );
                })}
                {hibridos.length > 1 && (
                  <tr className="border-t border-gray-200 text-gray-600">
                    <td className="py-2 pr-2 text-xs font-bold uppercase text-gray-400">Lote (promedio por ha)</td>
                    <td className="py-2 pr-2 font-semibold">{fmt(haHibridos, 1)}</td><td></td>
                    <td className="py-2 pr-2 font-semibold">{densProm != null ? fmt(densProm) : ""}</td>
                    <td className="py-2 pr-2 font-semibold">{plantasProm != null ? fmt(plantasProm) : ""}</td><td></td>
                    <td className="py-2 pr-2 text-right font-bold">{logroLote != null ? <span className={colorLogro(logroLote)}>{fmt(logroLote, 1)}%</span> : ""}</td><td></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {loteHa && haHibridos > 0 && Math.abs(haHibridos - Number(loteHa)) > 0.5 && (
          <p className="text-[11px] text-amber-600 mt-2">Las ha de los híbridos ({fmt(haHibridos, 1)}) no suman las del lote ({fmt(Number(loteHa), 1)}).</p>
        )}
        {semillasSembradas.some((x) => x.densidad) && (
          <p className="text-[11px] text-gray-400 mt-2">La densidad sugerida desde la siembra se calcula con bolsas de {fmt(SEM_POR_BOLSA)} semillas.</p>
        )}
        {hayHibSucios && (
          <div className="mt-3 flex items-center gap-3">
            <button onClick={guardarHibridos} className="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0f1f17] text-white hover:bg-[#1a3329]">💾 Guardar híbridos</button>
            <span className="text-xs text-amber-600">Hay cambios sin guardar</span>
          </div>
        )}
      </div>

      {/* ══ ANÁLISIS DE SUELO ══ */}
      <div className={card}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-gray-800">🧪 Análisis de suelo</h2>
          {!nuevoAn && <button onClick={() => setNuevoAn({ ...ANALISIS_VACIO })} className="text-xs font-semibold bg-[#0f1f17] text-white px-3 py-2 rounded-xl">+ Agregar</button>}
        </div>
        {analisis.length === 0 && !nuevoAn && <p className="text-sm text-gray-400">Sin análisis cargados para esta campaña.</p>}
        {(analisis.length > 0 || nuevoAn) && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[11px] text-gray-400 uppercase tracking-wider">
                <th className="py-2 pr-3">Fecha</th><th className="py-2 pr-3">Prof. (cm)</th><th className="py-2 pr-3">pH</th><th className="py-2 pr-3">MO %</th>
                <th className="py-2 pr-3">P ppm</th><th className="py-2 pr-3">Nitratos NO₃ mg/kg</th><th className="py-2 pr-3">N-NO₃ ppm</th><th className="py-2 pr-3">N kg/ha</th><th className="py-2 pr-3">S ppm</th>
                <th className="py-2 pr-3">Zn ppm</th><th className="py-2 pr-3">Laboratorio</th><th></th>
              </tr></thead>
              <tbody>
                {analisis.filter((a) => a.id !== nuevoAn?.id).map((a) => {
                  const e = espesor(a.profundidad);
                  return (
                    <tr key={a.id} className="border-t border-gray-50">
                      <td className="py-2 pr-3 text-gray-600">{a.fecha || "—"}</td>
                      <td className="py-2 pr-3 font-semibold">{a.profundidad || "—"}</td>
                      <td className="py-2 pr-3">{a.ph ?? ""}</td><td className="py-2 pr-3">{a.mo ?? ""}</td>
                      <td className="py-2 pr-3">{a.p_ppm ?? ""}</td><td className="py-2 pr-3">{a.no3_ppm ?? ""}</td>
                      <td className="py-2 pr-3 text-gray-500">{nNitrato(a) != null ? fmt(nNitrato(a)!, 1) : ""}</td>
                      <td className="py-2 pr-3 text-gray-500">{nNitrato(a) != null && e ? fmt(nNitrato(a)! * e * DA * 0.1, 1) : ""}</td>
                      <td className="py-2 pr-3">{a.s_ppm ?? ""}</td><td className="py-2 pr-3">{a.zn_ppm ?? ""}</td>
                      <td className="py-2 pr-3 text-gray-500 text-xs">{a.laboratorio || ""}</td>
                      <td className="py-2 whitespace-nowrap">
                        <button title="Editar" onClick={() => setNuevoAn({
                          id: a.id, fecha: a.fecha || "", laboratorio: a.laboratorio || "", profundidad: a.profundidad || "",
                          ph: a.ph ?? "", mo: a.mo ?? "", p_ppm: a.p_ppm ?? "", no3_ppm: a.no3_ppm ?? (a.n_nitratos != null ? +(Number(a.n_nitratos) * NO3_A_N).toFixed(1) : ""), s_ppm: a.s_ppm ?? "", zn_ppm: a.zn_ppm ?? "",
                        })} className="text-xs mr-2">✏️</button>
                        <button title="Borrar" onClick={() => borrarAnalisis(a.id)} className="text-xs text-red-500">✕</button>
                      </td>
                    </tr>
                  );
                })}
                {nuevoAn && (
                  <tr className="border-t border-gray-100 bg-emerald-50/40">
                    <td className="py-2 pr-2"><input type="date" value={nuevoAn.fecha} onChange={(e) => setNuevoAn({ ...nuevoAn, fecha: e.target.value })} className="w-32 px-2 py-1.5 rounded-lg border border-gray-200 text-sm" /></td>
                    {["profundidad", "ph", "mo", "p_ppm", "no3_ppm"].map((k) => (
                      <td key={k} className="py-2 pr-2"><input value={nuevoAn[k]} onChange={(e) => setNuevoAn({ ...nuevoAn, [k]: e.target.value })}
                        className="w-16 px-2 py-1.5 rounded-lg border border-gray-200 text-sm" placeholder={k === "profundidad" ? "0-20" : ""} /></td>
                    ))}
                    <td className="py-2 pr-2 text-xs text-gray-400">{num(nuevoAn.no3_ppm) != null ? fmt(num(nuevoAn.no3_ppm)! / NO3_A_N, 1) : ""}</td>
                    <td className="py-2 pr-2 text-xs text-gray-400">{num(nuevoAn.no3_ppm) != null && espesor(nuevoAn.profundidad) ? fmt((num(nuevoAn.no3_ppm)! / NO3_A_N) * espesor(nuevoAn.profundidad)! * DA * 0.1, 1) : ""}</td>
                    {["s_ppm", "zn_ppm"].map((k) => (
                      <td key={k} className="py-2 pr-2"><input value={nuevoAn[k]} onChange={(e) => setNuevoAn({ ...nuevoAn, [k]: e.target.value })} className="w-16 px-2 py-1.5 rounded-lg border border-gray-200 text-sm" /></td>
                    ))}
                    <td className="py-2 pr-2"><input value={nuevoAn.laboratorio} onChange={(e) => setNuevoAn({ ...nuevoAn, laboratorio: e.target.value })} className="w-28 px-2 py-1.5 rounded-lg border border-gray-200 text-sm" /></td>
                    <td className="py-2 whitespace-nowrap">
                      <button onClick={guardarAnalisis} className="text-xs font-semibold bg-emerald-600 text-white px-2.5 py-1.5 rounded-lg mr-1">✓</button>
                      <button onClick={() => setNuevoAn(null)} className="text-xs text-gray-500">✕</button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-gray-400 mt-2">
          Cargá una fila por profundidad (0-20, 20-40, 40-60), con la profundidad real de cada muestra: el N en kg/ha depende del espesor.
          Cargá los nitratos (NO₃) en mg/kg como vienen en el análisis. N-NO₃ = NO₃ ÷ 4,43 · N kg/ha = N-NO₃ × espesor (cm) × {DA} (densidad aparente) × 0,1.
          Ej.: 52 mg/kg de NO₃ en 0-20 = 11,7 ppm de N-NO₃ = 28 kg N/ha.
        </p>
      </div>

      {/* ══ NITRÓGENO ALCANZADO ══ */}
      <div className={card}>
        <h2 className="font-bold text-gray-800 mb-3">🌿 Nitrógeno alcanzado</h2>
        <div className="grid grid-cols-3 gap-3 mb-4">
          <div className="rounded-xl bg-gray-50 p-3">
            <p className={lblCls}>Suelo (nitratos{estimado ? ", 0-60 estimado" : ""})</p>
            <p className="text-xl font-black text-gray-800">{fmt(nSuelo)} <span className="text-xs font-semibold text-gray-400">kg N/ha</span></p>
            <p className="text-[11px] text-gray-400">
              {!nSueloFilas.length ? "sin análisis con nitratos"
                : estimado ? `${fmt(ordenada, 1)} + ${fmt(factor, 2)} × ${fmt(nMedido, 1)} (0-20 medido)`
                : nSueloFilas.map((a) => a.profundidad).join(" + ") + " cm"}
            </p>
          </div>
          <div className="rounded-xl bg-gray-50 p-3">
            <p className={lblCls}>Fertilizantes</p>
            <p className="text-xl font-black text-gray-800">{fmt(nFert)} <span className="text-xs font-semibold text-gray-400">kg N/ha</span></p>
            <p className="text-[11px] text-gray-400">{fmt(pFert)} kg P₂O₅ · {fmt(sFert)} kg S por ha</p>
          </div>
          <div className="rounded-xl bg-[#0f1f17] p-3 text-white">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-white/50">N disponible total</p>
            <p className="text-2xl font-black">{fmt(nTotal)} <span className="text-xs font-semibold text-white/50">kg N/ha</span></p>
            {nObj ? <p className={`text-[11px] font-semibold ${nTotal >= nObj ? "text-emerald-300" : "text-amber-300"}`}>
              {nTotal >= nObj ? "✓ alcanza" : `faltan ${fmt(nObj - nTotal)}`} el objetivo de {fmt(nObj)}
            </p> : <p className="text-[11px] text-white/40">Cargá el N objetivo arriba para comparar</p>}
          </div>
        </div>
        {nObj ? (
          <div className="h-2.5 rounded-full bg-gray-100 overflow-hidden mb-4">
            <div className="h-full bg-emerald-500" style={{ width: `${Math.min((nSuelo / nObj) * 100, 100)}%`, float: "left", opacity: 0.55 }} />
            <div className="h-full bg-emerald-600" style={{ width: `${Math.min((nFert / nObj) * 100, Math.max(100 - (nSuelo / nObj) * 100, 0))}%`, float: "left" }} />
          </div>
        ) : null}

        <div className="flex flex-wrap items-end gap-3 mb-4 text-sm">
          <div>
            <p className={lblCls}>Ordenada (kg N/ha)</p>
            <input type="number" step="0.5" value={datos.ordenada_0_60} onChange={(e) => set("ordenada_0_60", e.target.value)}
              className="w-24 px-2 py-1.5 rounded-lg border border-gray-200 mt-1" placeholder={String(ORDENADA_DEF).replace(".", ",")} />
          </div>
          <div>
            <p className={lblCls}>Factor 0-20 → 0-60</p>
            <input type="number" step="0.05" value={datos.factor_0_60} onChange={(e) => set("factor_0_60", e.target.value)}
              className="w-24 px-2 py-1.5 rounded-lg border border-gray-200 mt-1" placeholder={String(FACTOR_DEF).replace(".", ",")} />
          </div>
          <div>
            <p className={lblCls}>Densidad aparente</p>
            <input type="number" step="0.05" value={datos.densidad_aparente} onChange={(e) => set("densidad_aparente", e.target.value)}
              className="w-24 px-2 py-1.5 rounded-lg border border-gray-200 mt-1" placeholder={String(DA_DEF).replace(".", ",")} />
          </div>
          {cambiado && <button onClick={guardar} className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-[#0f1f17] text-white">💾 Guardar</button>}
          <p className="text-[11px] text-gray-400 flex-1 min-w-[240px]">
            Si solo hay muestra de 0-20: N 0-60 = ordenada + factor × N 0-20 (kg/ha). Por defecto Melchiori y Barbagelata (INTA Paraná, Entre Ríos): 13,5 + 1,85 × N 0-20.
            Para usar el factor de INTA Anguil poné ordenada 0 y factor 2,35. Si cargás 20-40 y 40-60, se usa lo medido.
          </p>
        </div>

        {fert.length === 0 ? (
          <p className="text-sm text-gray-400">No hay fertilizantes aplicados en las labores de esta campaña.</p>
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] text-gray-400 uppercase tracking-wider">
              <th className="py-2 pr-3">Fecha</th><th className="py-2 pr-3">Labor</th><th className="py-2 pr-3">Fertilizante</th>
              <th className="py-2 pr-3 text-right">Dosis</th><th className="py-2 pr-3 text-right">% N</th><th className="py-2 text-right">kg N/ha</th>
            </tr></thead>
            <tbody>
              {fert.map((f) => (
                <tr key={f.id} className="border-t border-gray-50">
                  <td className="py-2 pr-3 text-gray-600">{f.lab?.Fecha}</td>
                  <td className="py-2 pr-3">{f.lab?.Tipo} <span className="text-gray-400 text-xs">· {fmt(f.ha)} ha</span></td>
                  <td className="py-2 pr-3 font-semibold">{f.insumos?.nombre}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmt(f.kgHa)} kg/ha</td>
                  <td className="py-2 pr-3 text-right">
                    {f.insumos?.n_pct != null ? fmt(f.insumos.n_pct, 1) : <span className="text-red-500 font-semibold">falta</span>}
                  </td>
                  <td className="py-2 text-right font-bold tabular-nums">{fmt(f.nHa, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {sinPct.length > 0 && (
          <div className="mt-3 bg-amber-50 rounded-xl p-3 text-sm">
            <p className="text-amber-800 font-semibold mb-2">Cargá el % de N de estos fertilizantes (queda guardado para siempre):</p>
            {sinPct.map((ins: any) => (
              <div key={ins.id} className="flex items-center gap-2 mb-1.5">
                <span className="w-56 truncate">{ins.nombre}</span>
                <input type="number" value={pctEdit[ins.id] ?? ""} onChange={(e) => setPctEdit({ ...pctEdit, [ins.id]: e.target.value })}
                  className="w-20 px-2 py-1 rounded-lg border border-gray-200" placeholder="% N" />
                <button onClick={() => guardarPct(String(ins.id))} className="text-xs font-semibold bg-[#0f1f17] text-white px-2.5 py-1 rounded-lg">Guardar</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
