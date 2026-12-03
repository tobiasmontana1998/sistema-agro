"use client";

// ════════════════════════════════════════════════════════════════════════════
// CONCILIACIÓN BANCARIA
// ----------------------------------------------------------------------------
// Se sube el PDF del resumen del banco y se compara cada movimiento con el
// sistema:
//   • Transferencias enviadas  → pagos cargados en Gastos (pagos_facturas).
//   • Transferencias recibidas → Aportes (SOLO se muestran, nunca se tocan).
//   • Impuestos y comisiones   → comprobantes del banco del mes. Si faltan,
//     se agregan (copiando el formato del mes anterior) con su pago.
//   • Saldos del banco vs. la cuenta Bancos de la contabilidad.
// ════════════════════════════════════════════════════════════════════════════

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { createBrowserClient } from "@supabase/ssr";
import type { MovBanco, Resumen } from "@/lib/resumenBanco";

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

const CUIT_SANTANDER = "30500008454";
const TOL = 0.5;      // pesos de tolerancia al comparar importes
const DIAS = 7;       // días de tolerancia al comparar fechas

const fmt = (n: number) => (Number(n) || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtF = (d?: string | null) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "");
const soloDig = (s?: string | null) => String(s || "").replace(/\D/g, "");
const r2 = (n: number) => Math.round((n || 0) * 100) / 100;
const dias = (a: string, b: string) => Math.abs((new Date(a).getTime() - new Date(b).getTime()) / 86400000);
const sumarDias = (f: string, n: number) => { const d = new Date(f + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const mmyy = (f: string) => f.slice(5, 7) + f.slice(2, 4);

async function traerTodo(armar: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await armar().range(desde, desde + 999);
    if (error || !data) break;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

async function dolarDeFecha(fecha: string): Promise<number | null> {
  try {
    const res = await fetch("https://api.bluelytics.com.ar/v2/evolution.json");
    const data = await res.json();
    let e = data.find((d: any) => d.date.startsWith(fecha));
    if (!e) e = data[data.length - 1];
    return (e.value_buy + e.value_sell) / 2;
  } catch { return null; }
}

const ES_GASTO_BANCO = ["imp_25413", "comision", "iva", "percepcion_iva", "iibb", "sellos"];

type Match = { estado: "ok" | "falta" | "dudoso" | "info"; texto: string; link?: string };
type NuevoComp = {
  clave: "imp" | "com"; titulo: string; numero: string; fecha: string; concepto: string;
  neto: number; iva: number; percepcion: number; total: number; plantilla: any | null; crear: boolean;
};

export default function ConciliacionBanco() {
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState("");
  const [res, setRes] = useState<Resumen | null>(null);
  const [cargando, setCargando] = useState(false);
  const [pagos, setPagos] = useState<any[]>([]);
  const [aportes, setAportes] = useState<any[]>([]);
  const [provs, setProvs] = useState<any[]>([]);
  const [compBanco, setCompBanco] = useState<any[]>([]);
  const [plantillas, setPlantillas] = useState<any[]>([]);
  const [saldoSis, setSaldoSis] = useState<{ ini: number | null; fin: number | null }>({ ini: null, fin: null });
  const [nuevos, setNuevos] = useState<NuevoComp[] | null>(null);
  const [registrarPago, setRegistrarPago] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [filtro, setFiltro] = useState<"todos" | "pendientes">("todos");

  // ── 1. Leer el PDF ──
  const subir = async (file: File) => {
    setError(""); setRes(null); setNuevos(null); setSubiendo(true);
    const fd = new FormData();
    fd.append("pdf", file);
    try {
      const r = await fetch("/api/banco/resumen", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok || j.error) { setError(j.error || "No se pudo leer el PDF"); setSubiendo(false); return; }
      setRes(j);
      await cargarSistema(j);
    } catch (e: any) { setError("No se pudo leer el PDF: " + e.message); }
    setSubiendo(false);
  };

  // ── 2. Traer del sistema lo del período ──
  const cargarSistema = async (r: Resumen) => {
    setCargando(true);
    try { await compararConSistema(r); }
    catch (e: any) { setError("No se pudo traer los datos del sistema: " + (e?.message || e)); }
    finally { setCargando(false); }
  };
  const compararConSistema = async (r: Resumen) => {
    const desde = sumarDias(r.desde, -DIAS), hasta = sumarDias(r.hasta, DIAS);
    const [pg, ap, pv, cuentas] = await Promise.all([
      traerTodo(() => supabase.from("pagos_facturas")
        .select("id, fecha, monto, factura_id, facturas(id, Numero_factura, tipo_comprobante, proveedor_id, proveedores(razon_social, cuit))")
        .gte("fecha", desde).lte("fecha", hasta).order("id")),
      traerTodo(() => supabase.from("aportes").select("id, fecha, socio, monto").gte("fecha", desde).lte("fecha", hasta).order("id")),
      traerTodo(() => supabase.from("proveedores").select("id, razon_social, cuit").order("id")),
      supabase.from("cuentas").select("id, codigo").eq("codigo", "1.1.1.90"),
    ]);
    setPagos(pg); setAportes(ap); setProvs(pv);

    // Comprobantes del banco (Santander) del mes y anteriores para usar de modelo
    const santander = pv.find((p: any) => soloDig(p.cuit) === CUIT_SANTANDER);
    if (santander) {
      const comps = await traerTodo(() => supabase.from("facturas")
        .select("id, Fecha, Numero_factura, Concepto, Tipo, tipo_comprobante, Monto, monto_neto, monto_iva, alicuota_iva, no_gravado, percepciones, Actividad_id, cuenta_id, proveedor_id, factura_alicuotas(alicuota, neto_original, iva_original)")
        .eq("proveedor_id", santander.id).order("Fecha", { ascending: false }));
      const ids = comps.map((c: any) => c.id);
      const pgs = ids.length ? await traerTodo(() => supabase.from("pagos_facturas").select("factura_id, monto").in("factura_id", ids).order("id")) : [];
      const conPago = comps.map((c: any) => ({ ...c, pagado: pgs.filter((p: any) => p.factura_id === c.id).reduce((a: number, p: any) => a + Number(p.monto || 0), 0) }));
      setCompBanco(conPago.filter((c: any) => c.Fecha >= r.desde && c.Fecha <= r.hasta));
      setPlantillas(conPago.filter((c: any) => c.Fecha < r.desde));
    } else { setCompBanco([]); setPlantillas([]); }

    // Saldo de Bancos en la contabilidad al inicio y al cierre
    const cuentaId = cuentas.data?.[0]?.id;
    if (cuentaId) {
      const lineas = await traerTodo(() => supabase.from("asiento_lineas")
        .select("debe, haber, asientos!inner(fecha)").eq("cuenta_id", cuentaId).lte("asientos.fecha", r.hasta).order("id"));
      const ini = lineas.filter((l: any) => l.asientos.fecha < r.desde).reduce((a: number, l: any) => a + Number(l.debe) - Number(l.haber), 0);
      const fin = lineas.reduce((a: number, l: any) => a + Number(l.debe) - Number(l.haber), 0);
      setSaldoSis({ ini: r2(ini), fin: r2(fin) });
    } else setSaldoSis({ ini: null, fin: null });
  };

  // ── 3. Comparar ──
  const provPorCuit = (cuit: string) => provs.find((p) => cuit && soloDig(p.cuit) === cuit);

  const conciliacion = useMemo(() => {
    if (!res) return { filas: [] as { m: MovBanco; match: Match }[], pagosSinBanco: [] as any[], aportesSinBanco: [] as any[] };
    const usadosP = new Set<string>(), usadosA = new Set<string>();
    const filas = res.movimientos.map((m) => {
      let match: Match;
      if (ES_GASTO_BANCO.includes(m.tipo)) {
        match = { estado: "info", texto: "Gasto bancario: va en el comprobante del mes (abajo)" };
      } else if (m.debito > 0) {
        const prov = provPorCuit(m.cuit);
        const cand = pagos.filter((p) => !usadosP.has(p.id) && dias(p.fecha, m.fecha) <= DIAS);
        // a) un pago por el mismo importe
        let elegidos = cand.filter((p) => Math.abs(Number(p.monto) - m.debito) <= TOL)
          .sort((a, b) => Number(soloDig(b.facturas?.proveedores?.cuit) === m.cuit) - Number(soloDig(a.facturas?.proveedores?.cuit) === m.cuit) || dias(a.fecha, m.fecha) - dias(b.fecha, m.fecha))
          .slice(0, 1);
        // b) varios pagos del mismo proveedor y fecha que suman la transferencia
        if (!elegidos.length && prov) {
          const grupo = cand.filter((p) => p.facturas?.proveedor_id === prov.id);
          const porFecha: Record<string, any[]> = {};
          for (const p of grupo) (porFecha[p.fecha] ||= []).push(p);
          for (const g of Object.values(porFecha)) {
            if (Math.abs(g.reduce((a, p) => a + Number(p.monto), 0) - m.debito) <= TOL) { elegidos = g; break; }
          }
        }
        if (elegidos.length) {
          elegidos.forEach((p) => usadosP.add(p.id));
          const p0 = elegidos[0];
          const provPago = p0.facturas?.proveedores;
          const cuitDistinto = m.cuit && provPago?.cuit && soloDig(provPago.cuit) !== m.cuit;
          match = {
            estado: cuitDistinto ? "dudoso" : "ok",
            texto: `Pago a ${provPago?.razon_social || "?"} · ${elegidos.map((p) => p.facturas?.Numero_factura).join(", ")}${elegidos.length > 1 ? ` (${elegidos.length} facturas)` : ""}${p0.fecha !== m.fecha ? ` · cargado el ${fmtF(p0.fecha)}` : ""}${cuitDistinto ? " · ⚠️ el CUIT de la transferencia es de otro proveedor" : ""}`,
            link: p0.facturas?.id ? `/control-gestion/facturas?id=${p0.facturas.id}` : undefined,
          };
        } else {
          match = {
            estado: "falta",
            texto: prov ? `No está cargado el pago a ${prov.razon_social}` : `No está cargado (${m.contraparte || "sin destinatario"}${m.cuit ? ` · CUIT ${m.cuit}` : ""} no está en Proveedores)`,
            link: prov ? `/control-gestion/cuenta-corriente?proveedor=${prov.id}` : "/control-gestion/gastos",
          };
        }
      } else {
        // créditos → aportes (solo lectura)
        const a = aportes.filter((x) => !usadosA.has(x.id) && dias(x.fecha, m.fecha) <= DIAS && Math.abs(Number(x.monto) - m.credito) <= TOL)
          .sort((x, y) => dias(x.fecha, m.fecha) - dias(y.fecha, m.fecha))[0];
        if (a) {
          usadosA.add(a.id);
          match = { estado: "ok", texto: `Aporte ${a.socio}${a.fecha !== m.fecha ? ` · cargado el ${fmtF(a.fecha)}` : ""}` };
        } else {
          match = { estado: "falta", texto: "No está en Aportes. Si es un aporte, cargalo vos desde Aportes.", link: "/control-gestion/aportes" };
        }
      }
      return { m, match };
    });
    const pagosSinBanco = pagos.filter((p) => !usadosP.has(p.id) && p.fecha >= res.desde && p.fecha <= res.hasta
      && soloDig(p.facturas?.proveedores?.cuit) !== CUIT_SANTANDER);
    const aportesSinBanco = aportes.filter((a) => !usadosA.has(a.id) && a.fecha >= res.desde && a.fecha <= res.hasta);
    return { filas, pagosSinBanco, aportesSinBanco };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res, pagos, aportes, provs]);

  // ── 4. Gastos bancarios del mes ──
  const gastos = useMemo(() => {
    const g = { impDeb: 0, impCred: 0, com: 0, iva: 0, percIva: 0, iibb: 0, sellos: 0 };
    for (const m of res?.movimientos || []) {
      const v = m.debito - m.credito;
      if (m.tipo === "imp_25413") { if (/cr[eé]dito/i.test(m.descripcion)) g.impCred += v; else g.impDeb += v; }
      else if (m.tipo === "comision") g.com += v;
      else if (m.tipo === "iva") g.iva += v;
      else if (m.tipo === "percepcion_iva") g.percIva += v;
      else if (m.tipo === "iibb") g.iibb += v;
      else if (m.tipo === "sellos") g.sellos += v;
    }
    return { ...g, imp: r2(g.impDeb + g.impCred), com: r2(g.com), iva: r2(g.iva) };
  }, [res]);

  const esComprobanteImp = (c: any) => !(Number(c.monto_iva) > 0) && !(Number(c.alicuota_iva) > 0);
  const yaImp = compBanco.filter(esComprobanteImp);
  const yaCom = compBanco.filter((c) => !esComprobanteImp(c));
  const totImpCargado = yaImp.reduce((a, c) => a + Number(c.Monto || 0), 0);
  const totComCargado = yaCom.reduce((a, c) => a + Number(c.monto_neto || 0), 0);
  const faltaImp = gastos.imp > TOL && Math.abs(totImpCargado - gastos.imp) > TOL;
  const faltaCom = gastos.com > TOL && Math.abs(totComCargado - gastos.com) > TOL;
  const compSinPago = compBanco.filter((c) => Number(c.pagado) < Number(c.Monto) - TOL);

  const prepararNuevos = () => {
    if (!res) return;
    const santander = provs.find((p) => soloDig(p.cuit) === CUIT_SANTANDER);
    if (!santander) { alert("No encuentro al Banco Santander (CUIT 30-50000845-4) en Proveedores. Cargalo primero."); return; }
    const numDesde = (pl: any) => {
      if (!pl?.Numero_factura || !pl?.Fecha) return "";
      const n = String(pl.Numero_factura);
      return n.endsWith(mmyy(pl.Fecha)) ? n.slice(0, -4) + mmyy(res.hasta) : "";
    };
    const plImp = plantillas.find(esComprobanteImp) || null;
    const plCom = plantillas.find((c) => !esComprobanteImp(c)) || null;
    const mes = new Date(res.hasta + "T12:00:00").toLocaleDateString("es-AR", { month: "long", year: "numeric" });
    // El concepto del mes anterior con el mes nuevo ("… agosto" → "… septiembre")
    const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
    const mesNuevo = MESES[Number(res.hasta.slice(5, 7)) - 1];
    const conceptoDe = (pl: any, def: string) => {
      if (!pl?.Concepto) return def;
      let c = String(pl.Concepto).replace(new RegExp(MESES.join("|"), "gi"), (m) => (m[0] === m[0].toUpperCase() ? mesNuevo[0].toUpperCase() + mesNuevo.slice(1) : mesNuevo));
      if (pl.Fecha) c = c.replace(pl.Fecha.slice(5, 7) + "/" + pl.Fecha.slice(0, 4), res.hasta.slice(5, 7) + "/" + res.hasta.slice(0, 4));
      return c;
    };
    const lista: NuevoComp[] = [];
    if (faltaImp) lista.push({
      clave: "imp", titulo: "Impuesto ley 25.413 (débitos y créditos)", numero: numDesde(plImp), fecha: res.hasta,
      concepto: conceptoDe(plImp, `Impuesto ley 25.413 - ${mes}`), neto: gastos.imp, iva: 0, percepcion: 0, total: gastos.imp, plantilla: plImp, crear: true,
    });
    if (faltaCom) lista.push({
      clave: "com", titulo: "Comisiones bancarias + IVA", numero: numDesde(plCom), fecha: res.hasta,
      concepto: conceptoDe(plCom, `Comisiones bancarias - ${mes}`), neto: gastos.com, iva: gastos.iva, percepcion: r2(gastos.percIva),
      total: r2(gastos.com + gastos.iva + gastos.percIva), plantilla: plCom, crear: true,
    });
    setNuevos(lista);
  };

  const crearComprobantes = async () => {
    if (!nuevos || !res) return;
    const santander = provs.find((p) => soloDig(p.cuit) === CUIT_SANTANDER);
    const aCrear = nuevos.filter((n) => n.crear);
    if (aCrear.some((n) => !n.numero.trim())) { alert("Poné el número de cada comprobante."); return; }
    setGuardando(true);
    const dolar = await dolarDeFecha(res.hasta);
    for (const n of aCrear) {
      const pl = n.plantilla || {};
      const enNoGravado = n.clave === "imp" && Number(pl.no_gravado) > 0 && !(Number(pl.monto_neto) > 0);
      const payload: any = {
        Fecha: n.fecha, proveedor_id: santander.id, Numero_factura: n.numero.trim(), Concepto: n.concepto,
        Tipo: pl.Tipo || "Servicios", tipo_comprobante: pl.tipo_comprobante || "Otro",
        Monto: r2(n.total), monto_neto: enNoGravado ? 0 : r2(n.neto), monto_iva: r2(n.iva),
        alicuota_iva: n.clave === "com" ? 21 : 0, no_gravado: enNoGravado ? r2(n.neto) : 0,
        percepciones: r2(n.percepcion), retenciones: 0, moneda: "ARS", dolar,
        monto_usd: dolar ? r2(n.total / dolar) : null,
        Actividad_id: pl.Actividad_id || null, ...(pl.cuenta_id ? { cuenta_id: pl.cuenta_id } : {}),
      };
      const { data: f, error } = await supabase.from("facturas").insert([payload]).select().single();
      if (error) { setGuardando(false); alert(`Error creando ${n.titulo}: ${error.message}`); return; }
      if (!enNoGravado) {
        await supabase.from("factura_alicuotas").insert([{
          factura_id: f.id, alicuota: n.clave === "com" ? 21 : 0, neto_original: r2(n.neto), iva_original: r2(n.iva),
          neto_ars: r2(n.neto), iva_ars: r2(n.iva), orden: 0,
        }]);
      }
      if (registrarPago) {
        const { error: ep } = await supabase.from("pagos_facturas").insert([{ factura_id: f.id, monto: r2(n.total), fecha: n.fecha }]);
        if (!ep) await supabase.from("facturas").update({ pagada: true }).eq("id", f.id);
      }
    }
    setGuardando(false);
    setNuevos(null);
    await cargarSistema(res);
  };

  const pagarComprobante = async (c: any) => {
    if (!res) return;
    const falta = r2(Number(c.Monto) - Number(c.pagado));
    const { error } = await supabase.from("pagos_facturas").insert([{ factura_id: c.id, monto: falta, fecha: c.Fecha }]);
    if (error) { alert("Error: " + error.message); return; }
    await supabase.from("facturas").update({ pagada: true }).eq("id", c.id);
    await cargarSistema(res);
  };

  // ── estilos ──
  const card: React.CSSProperties = { background: "white", borderRadius: 12, boxShadow: "0 1px 4px rgba(0,0,0,0.06)", padding: 20, marginBottom: 20 };
  const th: React.CSSProperties = { textAlign: "left", padding: "9px 10px", fontSize: 11, color: "#888", fontWeight: 700, letterSpacing: 0.4, borderBottom: "1px solid #eee", whiteSpace: "nowrap" };
  const thR: React.CSSProperties = { ...th, textAlign: "right" };
  const td: React.CSSProperties = { padding: "8px 10px", fontSize: 13, borderBottom: "1px solid #f3f3f3", verticalAlign: "top" };
  const tdR: React.CSSProperties = { ...td, textAlign: "right", whiteSpace: "nowrap" };
  const btn: React.CSSProperties = { padding: "7px 12px", borderRadius: 8, border: "1px solid #ddd", background: "white", fontSize: 13, cursor: "pointer", whiteSpace: "nowrap", color: "#333", textDecoration: "none" };
  const btnDark: React.CSSProperties = { ...btn, background: "#0f1f17", color: "white", border: "none", fontWeight: 600 };
  const input: React.CSSProperties = { padding: "7px 9px", borderRadius: 8, border: "1px solid #e0e0e0", fontSize: 13 };
  const icono = (e: Match["estado"]) => (e === "ok" ? "✅" : e === "falta" ? "❌" : e === "dudoso" ? "⚠️" : "🏦");
  const kpi = (t: string, banco: number, sis: number | null) => {
    const dif = sis == null ? null : r2(banco - sis);
    return (
      <div style={{ flex: 1, minWidth: 220, background: "#fafafa", borderRadius: 10, padding: 14 }}>
        <div style={{ fontSize: 11, color: "#888", fontWeight: 700 }}>{t}</div>
        <div style={{ fontSize: 13, marginTop: 6 }}>Banco: <b>${fmt(banco)}</b></div>
        <div style={{ fontSize: 13 }}>Sistema: <b>{sis == null ? "—" : `$${fmt(sis)}`}</b></div>
        {dif != null && (
          <div style={{ fontSize: 13, fontWeight: 700, marginTop: 4, color: Math.abs(dif) <= TOL ? "#2e7d32" : "#c62828" }}>
            {Math.abs(dif) <= TOL ? "✅ Coincide" : `Diferencia: $${fmt(dif)}`}
          </div>
        )}
      </div>
    );
  };

  const filas = conciliacion.filas.filter((f) => filtro === "todos" || f.match.estado === "falta" || f.match.estado === "dudoso");
  const pendientes = conciliacion.filas.filter((f) => f.match.estado === "falta" || f.match.estado === "dudoso").length;

  return (
    <div style={{ maxWidth: 1200, margin: "0 auto" }}>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>🏦 Conciliación bancaria</h1>
        <p style={{ margin: "4px 0 0", color: "#888", fontSize: 14 }}>
          Subí el resumen de cuenta del Santander (PDF) y se compara cada movimiento con lo cargado en el sistema.
        </p>
      </div>

      <div style={card}>
        <label style={{ ...btnDark, display: "inline-block", padding: "10px 18px", fontSize: 14 }}>
          {subiendo ? "Leyendo…" : "📄 Subir resumen (PDF)"}
          <input type="file" accept="application/pdf" style={{ display: "none" }} disabled={subiendo}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) subir(f); e.target.value = ""; }} />
        </label>
        {error && <div style={{ marginTop: 12, color: "#c62828", fontSize: 14 }}>{error}</div>}
        {res && (
          <div style={{ marginTop: 12, fontSize: 13, color: "#555" }}>
            {res.banco} · Cuenta {res.cuenta} · del <b>{fmtF(res.desde)}</b> al <b>{fmtF(res.hasta)}</b> · {res.movimientos.length} movimientos
            {res.avisos.map((a, i) => <div key={i} style={{ color: "#e65100", marginTop: 4 }}>⚠️ {a}</div>)}
          </div>
        )}
      </div>

      {res && (cargando ? <div style={{ ...card, color: "#888" }}>Comparando con el sistema…</div> : (
        <>
          {/* ══ SALDOS ══ */}
          <div style={{ ...card, display: "flex", gap: 14, flexWrap: "wrap" }}>
            {kpi(`SALDO AL ${fmtF(sumarDias(res.desde, -1))}`, res.saldoInicial, saldoSis.ini)}
            {kpi(`SALDO AL ${fmtF(res.hasta)}`, res.saldoFinal, saldoSis.fin)}
            <div style={{ flex: 2, minWidth: 260, fontSize: 12, color: "#888", alignSelf: "center" }}>
              El saldo del sistema es la cuenta <b>Bancos</b> de la contabilidad. Si no coincide, mirá los ❌ de abajo:
              pagos o aportes sin cargar, o impuestos del banco que faltan.
            </div>
          </div>

          {/* ══ MOVIMIENTOS ══ */}
          <div style={card}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Movimientos</div>
              <button onClick={() => setFiltro("todos")} style={filtro === "todos" ? btnDark : btn}>Todos</button>
              <button onClick={() => setFiltro("pendientes")} style={filtro === "pendientes" ? btnDark : btn}>Para revisar ({pendientes})</button>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>
                <th style={th}>FECHA</th><th style={th}>MOVIMIENTO</th><th style={thR}>DÉBITO</th><th style={thR}>CRÉDITO</th>
                <th style={thR}>SALDO</th><th style={th}>EN EL SISTEMA</th>
              </tr></thead>
              <tbody>
                {filas.map(({ m, match }, i) => (
                  <tr key={i} style={{ background: match.estado === "falta" ? "#fff5f5" : match.estado === "dudoso" ? "#fffbea" : "white" }}>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtF(m.fecha)}</td>
                    <td style={td}>
                      <div style={{ fontWeight: 600 }}>{m.descripcion}</div>
                      {m.detalle && <div style={{ fontSize: 11, color: "#888" }}>{m.detalle}</div>}
                    </td>
                    <td style={{ ...tdR, color: "#c62828" }}>{m.debito ? `$${fmt(m.debito)}` : ""}</td>
                    <td style={{ ...tdR, color: "#2e7d32" }}>{m.credito ? `$${fmt(m.credito)}` : ""}</td>
                    <td style={{ ...tdR, color: "#888" }}>${fmt(m.saldo)}</td>
                    <td style={{ ...td, fontSize: 12 }}>
                      {icono(match.estado)} {match.link ? <Link href={match.link} style={{ color: match.estado === "falta" ? "#c62828" : "#1565c0" }}>{match.texto}</Link> : <span style={{ color: "#666" }}>{match.texto}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ══ GASTOS E IMPUESTOS BANCARIOS ══ */}
          <div style={card}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>Impuestos y gastos del banco</div>
            <table style={{ width: "100%", borderCollapse: "collapse", maxWidth: 720 }}>
              <tbody>
                <tr><td style={td}>Impuesto ley 25.413 sobre débitos</td><td style={tdR}>${fmt(gastos.impDeb)}</td></tr>
                <tr><td style={td}>Impuesto ley 25.413 sobre créditos</td><td style={tdR}>${fmt(gastos.impCred)}</td></tr>
                <tr><td style={{ ...td, fontWeight: 700 }}>Total impuesto ley 25.413</td><td style={{ ...tdR, fontWeight: 700 }}>${fmt(gastos.imp)}</td></tr>
                <tr><td style={{ ...td, fontSize: 12, color: "#888" }}>&nbsp;&nbsp;33% computable a cuenta de Ganancias</td><td style={{ ...tdR, fontSize: 12, color: "#888" }}>${fmt(gastos.imp * 0.33)}</td></tr>
                <tr><td style={td}>Comisiones (neto)</td><td style={tdR}>${fmt(gastos.com)}</td></tr>
                <tr><td style={td}>IVA 21% de comisiones</td><td style={tdR}>
                  ${fmt(gastos.iva)}
                  {gastos.com > 0 && Math.abs(gastos.iva - gastos.com * 0.21) > 1 && <span style={{ color: "#e65100", fontSize: 11 }}> (≠ 21% de las comisiones)</span>}
                </td></tr>
                {gastos.percIva > 0 && <tr><td style={td}>Percepción de IVA</td><td style={tdR}>${fmt(gastos.percIva)}</td></tr>}
                {gastos.iibb > 0 && <tr><td style={td}>Retención/percepción IIBB <span style={{ color: "#e65100", fontSize: 11 }}>(cargala a mano)</span></td><td style={tdR}>${fmt(gastos.iibb)}</td></tr>}
                {gastos.sellos > 0 && <tr><td style={td}>Impuesto de sellos <span style={{ color: "#e65100", fontSize: 11 }}>(cargalo a mano)</span></td><td style={tdR}>${fmt(gastos.sellos)}</td></tr>}
              </tbody>
            </table>

            <div style={{ marginTop: 14, fontSize: 13 }}>
              <div>{faltaImp ? "❌" : gastos.imp > TOL ? "✅" : "—"} <b>Impuesto 25.413:</b> {yaImp.length
                ? `cargado ${yaImp.map((c) => c.Numero_factura).join(", ")} por $${fmt(totImpCargado)}${faltaImp ? ` (el banco dice $${fmt(gastos.imp)})` : ""}`
                : gastos.imp > TOL ? "no está cargado" : "no hubo"}</div>
              <div>{faltaCom ? "❌" : gastos.com > TOL ? "✅" : "—"} <b>Comisiones:</b> {yaCom.length
                ? `cargado ${yaCom.map((c) => c.Numero_factura).join(", ")} por $${fmt(totComCargado)} + IVA${faltaCom ? ` (el banco dice $${fmt(gastos.com)})` : ""}`
                : gastos.com > TOL ? "no está cargado" : "no hubo"}</div>
              {compSinPago.map((c) => (
                <div key={c.id} style={{ marginTop: 6 }}>
                  ⚠️ {c.Numero_factura} no tiene registrado el pago (débito automático).{" "}
                  <button onClick={() => pagarComprobante(c)} style={btn}>Registrar débito</button>
                </div>
              ))}
            </div>

            {(faltaImp || faltaCom) && !nuevos && (
              <button onClick={prepararNuevos} style={{ ...btnDark, marginTop: 14, padding: "10px 18px" }}>➕ Agregar lo que falta</button>
            )}

            {nuevos && (
              <div style={{ marginTop: 16, background: "#f7fbff", borderRadius: 10, padding: 14 }}>
                <div style={{ fontSize: 13, marginBottom: 10, color: "#555" }}>
                  Se crean como comprobantes del Banco Santander, con el mismo formato del mes anterior. Revisá el número antes de crear.
                </div>
                {nuevos.map((n, i) => (
                  <div key={n.clave} style={{ display: "grid", gridTemplateColumns: "24px 1.4fr 1fr 130px 1.6fr 140px", gap: 8, alignItems: "center", marginBottom: 8 }}>
                    <input type="checkbox" checked={n.crear} onChange={(e) => setNuevos(nuevos.map((x, j) => j === i ? { ...x, crear: e.target.checked } : x))} />
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{n.titulo}</div>
                    <input value={n.numero} placeholder="N° comprobante" style={input}
                      onChange={(e) => setNuevos(nuevos.map((x, j) => j === i ? { ...x, numero: e.target.value } : x))} />
                    <input type="date" value={n.fecha} style={input}
                      onChange={(e) => setNuevos(nuevos.map((x, j) => j === i ? { ...x, fecha: e.target.value } : x))} />
                    <input value={n.concepto} style={input}
                      onChange={(e) => setNuevos(nuevos.map((x, j) => j === i ? { ...x, concepto: e.target.value } : x))} />
                    <div style={{ fontSize: 13, textAlign: "right" }}>
                      <b>${fmt(n.total)}</b>
                      {n.iva > 0 && <div style={{ fontSize: 11, color: "#888" }}>neto {fmt(n.neto)} + IVA {fmt(n.iva)}</div>}
                    </div>
                  </div>
                ))}
                <label style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center", marginTop: 6 }}>
                  <input type="checkbox" checked={registrarPago} onChange={(e) => setRegistrarPago(e.target.checked)} />
                  Registrar también el pago (lo debitó el banco)
                </label>
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button onClick={crearComprobantes} disabled={guardando} style={{ ...btnDark, padding: "10px 18px", opacity: guardando ? 0.6 : 1 }}>
                    {guardando ? "Creando…" : "✓ Crear comprobantes"}
                  </button>
                  <button onClick={() => setNuevos(null)} style={btn}>Cancelar</button>
                </div>
              </div>
            )}
          </div>

          {/* ══ EN EL SISTEMA PERO NO EN EL BANCO ══ */}
          {(conciliacion.pagosSinBanco.length > 0 || conciliacion.aportesSinBanco.length > 0) && (
            <div style={card}>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>Cargado en el sistema pero no aparece en el resumen</div>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 10 }}>Puede ser un pago con otra fecha o importe, pagado desde otra cuenta, o cargado dos veces.</div>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <tbody>
                  {conciliacion.pagosSinBanco.map((p) => (
                    <tr key={p.id}>
                      <td style={td}>{fmtF(p.fecha)}</td>
                      <td style={td}>Pago a {p.facturas?.proveedores?.razon_social} · {p.facturas?.Numero_factura}</td>
                      <td style={tdR}>${fmt(Number(p.monto))}</td>
                      <td style={td}>{p.facturas?.id && <Link href={`/control-gestion/facturas?id=${p.facturas.id}`} style={{ color: "#1565c0", fontSize: 12 }}>Abrir</Link>}</td>
                    </tr>
                  ))}
                  {conciliacion.aportesSinBanco.map((a) => (
                    <tr key={a.id}>
                      <td style={td}>{fmtF(a.fecha)}</td>
                      <td style={td}>Aporte {a.socio}</td>
                      <td style={tdR}>${fmt(Number(a.monto))}</td>
                      <td style={td}></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ))}
    </div>
  );
}
