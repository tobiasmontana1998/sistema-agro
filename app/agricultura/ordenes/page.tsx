"use client";

// ════════════════════════════════════════════════════════════════════════════
// ÓRDENES DE TRABAJO
// ----------------------------------------------------------------------------
// 1. Se arma la orden: tipo, lote, ha, contratista, insumos con dosis por ha
//    (o se traen del plan de cultivo del lote).
// 2. Se manda al contratista: imprimir / PDF o WhatsApp.
// 3. Cuando la hace, "Marcar realizada": se cargan las cantidades reales y se
//    crea la labor con sus insumos (sale del stock, entra al costo del lote).
// ════════════════════════════════════════════════════════════════════════════

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createBrowserClient } from "@supabase/ssr";

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Supabase devuelve como máximo 1000 filas por consulta: esto pide de a 1000
// hasta traer todas.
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

const EMPRESA = "EL ENCUENTRO MSA S.A.";
const TIPOS = ["Pulverización", "Siembra", "Fertilización", "Cosecha", "Otra"];
// Qué categorías del plan corresponden a cada tipo de labor
const CATS_POR_TIPO: Record<string, string[]> = {
  "Pulverización": ["HERBICIDA", "INSECTICIDA", "FUNGICIDA", "COADYUVANTE"],
  "Siembra": ["SEMILLA", "CURASEMILLA", "FERTILIZANTE"],
  "Fertilización": ["FERTILIZANTE"],
};

const fmt = (n: number, dec = 2) => (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: dec });
const fmtF = (d?: string | null) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "");
const hoy = () => new Date().toISOString().slice(0, 10);
const nro = (n: number) => `OT-${String(n || 0).padStart(4, "0")}`;

type Item = { insumo_id: string; dosis_ha: string; cantidad: string };
type Form = {
  id?: string; tipo: string; fecha_prevista: string; lote_id: string; campania_id: string; cultivo: string;
  hectareas: string; contratista_id: string; volumen_caldo: string; indicaciones: string; items: Item[];
};
const FORM_VACIO: Form = {
  tipo: "Pulverización", fecha_prevista: "", lote_id: "", campania_id: "", cultivo: "", hectareas: "",
  contratista_id: "", volumen_caldo: "", indicaciones: "", items: [],
};

export default function OrdenesTrabajo() {
  const [cargando, setCargando] = useState(true);
  const [recargar, setRecargar] = useState(0);
  const [errorTabla, setErrorTabla] = useState(false);
  const [ordenes, setOrdenes] = useState<any[]>([]);
  const [itemsOrd, setItemsOrd] = useState<any[]>([]);
  const [lotes, setLotes] = useState<any[]>([]);
  const [insumos, setInsumos] = useState<any[]>([]);
  const [proveedores, setProveedores] = useState<any[]>([]);
  const [campanias, setCampanias] = useState<any[]>([]);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [filtro, setFiltro] = useState<"activas" | "todas">("activas");

  const [form, setForm] = useState<Form | null>(null);
  const [guardando, setGuardando] = useState(false);

  // Modal "marcar realizada"
  const [realizar, setRealizar] = useState<any | null>(null);
  const [real, setReal] = useState<{ fecha: string; hectareas: string; costo_ha: string; items: { insumo_id: string; cantidad: string }[] }>(
    { fecha: hoy(), hectareas: "", costo_ha: "", items: [] });

  useEffect(() => {
    const cargar = async () => {
      setCargando(true);
      const [o, it, l, i, p, c, sm] = await Promise.all([
        supabase.from("ordenes_trabajo").select("*").order("numero", { ascending: false }).limit(2000),
        supabase.from("ordenes_trabajo_items").select("*").order("orden").limit(20000),
        supabase.from("lotes").select("*"),
        supabase.from("insumos").select("id, nombre, unidad, categoria, subcategoria").order("nombre"),
        supabase.from("proveedores").select("id, razon_social, telefono, contacto_telefono, contacto_nombre").order("razon_social"),
        supabase.from("campanias").select("id, nombre, desde, hasta").order("desde", { ascending: false }),
        traerTodo(() => supabase.from("stock_movimientos").select("insumo_id, tipo, cantidad").order("id")),
      ]);
      setErrorTabla(!!o.error);
      setOrdenes(o.data || []);
      setItemsOrd(it.data || []);
      setLotes(l.data || []);
      setInsumos(i.data || []);
      setProveedores(p.data || []);
      setCampanias(c.data || []);
      const st: Record<string, number> = {};
      for (const m of sm) st[String(m.insumo_id)] = (st[String(m.insumo_id)] || 0) + (m.tipo === "entrada" ? 1 : -1) * Number(m.cantidad || 0);
      setStock(st);
      setCargando(false);
    };
    cargar();
  }, [recargar]);

  const loteDe = (id: string) => lotes.find((x) => String(x.id) === String(id));
  const insumoDe = (id: string) => insumos.find((x) => String(x.id) === String(id));
  const provDe = (id: string) => proveedores.find((x) => String(x.id) === String(id));
  const itemsDe = (ordenId: string) => itemsOrd.filter((x) => String(x.orden_id) === String(ordenId));
  const campaniaDeFecha = (f: string) => campanias.find((c) => f && f >= c.desde && f <= c.hasta);

  // ── formulario ──
  const setF = (patch: Partial<Form>) => setForm((prev) => (prev ? { ...prev, ...patch } : prev));
  const recalcularTotales = (items: Item[], ha: string) =>
    items.map((it) => ({ ...it, cantidad: it.dosis_ha && ha ? String(+(Number(it.dosis_ha) * Number(ha)).toFixed(3)) : it.cantidad }));

  const elegirLote = (loteId: string) => {
    const l = loteDe(loteId);
    const ha = l?.hectareas ? String(l.hectareas) : form?.hectareas || "";
    setForm((prev) => prev ? {
      ...prev, lote_id: loteId, hectareas: ha,
      cultivo: prev.cultivo || l?.cultivo_activo || "",
      items: recalcularTotales(prev.items, ha),
    } : prev);
  };

  const traerDelPlan = async () => {
    if (!form) return;
    const l = loteDe(form.lote_id);
    if (!l?.plan_id) { alert("Este lote no tiene un plan de cultivo vinculado."); return; }
    const { data } = await supabase.from("plan_items").select("insumo_id, cantidad_por_ha, categoria, orden, insumos(categoria, subcategoria)").eq("plan_id", l.plan_id).order("orden");
    const cats = CATS_POR_TIPO[form.tipo];
    const filas = (data || []).filter((pi: any) => {
      if (!cats) return true;
      const c = String(pi.categoria || pi.insumos?.subcategoria || pi.insumos?.categoria || "").toUpperCase();
      return cats.some((x) => c.startsWith(x.slice(0, 6)));
    });
    if (filas.length === 0) { alert(`El plan no tiene insumos de ${form.tipo.toLowerCase()}.`); return; }
    const nuevos: Item[] = filas
      .filter((pi: any) => !form.items.some((it) => it.insumo_id === String(pi.insumo_id)))
      .map((pi: any) => ({ insumo_id: String(pi.insumo_id), dosis_ha: String(pi.cantidad_por_ha || ""), cantidad: "" }));
    setF({ items: recalcularTotales([...form.items, ...nuevos], form.hectareas) });
  };

  const abrirNueva = () => setForm({ ...FORM_VACIO, fecha_prevista: hoy() });
  const abrirEditar = (o: any) => setForm({
    id: o.id, tipo: o.tipo || "", fecha_prevista: o.fecha_prevista || "", lote_id: o.lote_id || "",
    campania_id: o.campania_id || "", cultivo: o.cultivo || "", hectareas: o.hectareas != null ? String(o.hectareas) : "",
    contratista_id: o.contratista_id || "", volumen_caldo: o.volumen_caldo != null ? String(o.volumen_caldo) : "",
    indicaciones: o.indicaciones || "",
    items: itemsDe(o.id).map((it) => ({ insumo_id: String(it.insumo_id), dosis_ha: it.dosis_ha != null ? String(it.dosis_ha) : "", cantidad: it.cantidad != null ? String(it.cantidad) : "" })),
  });

  const guardar = async () => {
    if (!form) return;
    if (!form.tipo || !form.lote_id) { alert("Elegí el tipo de labor y el lote."); return; }
    const items = form.items.filter((it) => it.insumo_id);
    if (items.some((it) => !it.dosis_ha && !it.cantidad)) { alert("Hay insumos sin dosis ni cantidad."); return; }
    setGuardando(true);
    const campania = form.campania_id || campaniaDeFecha(form.fecha_prevista || hoy())?.id || null;
    const payload = {
      tipo: form.tipo, fecha_prevista: form.fecha_prevista || null, lote_id: form.lote_id, campania_id: campania,
      cultivo: form.cultivo || null, hectareas: form.hectareas ? Number(form.hectareas) : null,
      contratista_id: form.contratista_id || null, volumen_caldo: form.volumen_caldo ? Number(form.volumen_caldo) : null,
      indicaciones: form.indicaciones || null,
    };
    let ordenId = form.id;
    if (ordenId) {
      const { error } = await supabase.from("ordenes_trabajo").update(payload).eq("id", ordenId);
      if (error) { setGuardando(false); alert("Error: " + error.message); return; }
      await supabase.from("ordenes_trabajo_items").delete().eq("orden_id", ordenId);
    } else {
      const { data, error } = await supabase.from("ordenes_trabajo").insert([payload]).select().single();
      if (error) { setGuardando(false); alert("Error: " + error.message); return; }
      ordenId = data.id;
    }
    if (items.length > 0) {
      const { error } = await supabase.from("ordenes_trabajo_items").insert(items.map((it, i) => ({
        orden_id: ordenId, insumo_id: it.insumo_id, orden: i,
        dosis_ha: it.dosis_ha ? Number(it.dosis_ha) : null,
        cantidad: it.cantidad ? Number(it.cantidad) : (it.dosis_ha && form.hectareas ? Number(it.dosis_ha) * Number(form.hectareas) : null),
      })));
      if (error) { setGuardando(false); alert("Error en los insumos: " + error.message); return; }
    }
    setGuardando(false);
    setForm(null);
    setRecargar((n) => n + 1);
  };

  const cambiarEstado = async (o: any, estado: string) => {
    if (estado === "anulada" && !confirm(`¿Anular la orden ${nro(o.numero)}?`)) return;
    const { error } = await supabase.from("ordenes_trabajo").update({ estado }).eq("id", o.id);
    if (error) { alert("Error: " + error.message); return; }
    setRecargar((n) => n + 1);
  };

  // ── imprimir / PDF ──
  const imprimir = (o: any) => {
    const l = loteDe(o.lote_id);
    const p = provDe(o.contratista_id);
    const its = itemsDe(o.id);
    const filas = its.map((it) => {
      const ins = insumoDe(it.insumo_id);
      return `<tr><td>${ins?.nombre || "—"}</td><td class="r">${it.dosis_ha != null ? fmt(it.dosis_ha, 3) : ""} ${ins?.unidad || ""}/ha</td><td class="r"><b>${it.cantidad != null ? fmt(it.cantidad, 2) : ""} ${ins?.unidad || ""}</b></td></tr>`;
    }).join("");
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${nro(o.numero)} - ${o.tipo}</title>
<style>
  body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:32px;font-size:13px}
  h1{font-size:20px;margin:0} .sub{color:#555;margin-top:2px}
  .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:16px}
  .nro{font-size:18px;font-weight:bold;text-align:right}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin-bottom:16px}
  .k{color:#666;font-size:11px;text-transform:uppercase;letter-spacing:.5px} .v{font-size:14px;font-weight:bold}
  table{width:100%;border-collapse:collapse;margin-top:6px} th,td{border:1px solid #bbb;padding:7px 9px;text-align:left}
  th{background:#eee;font-size:11px;text-transform:uppercase} .r{text-align:right}
  .box{border:1px solid #bbb;padding:10px;margin-top:14px;min-height:40px;white-space:pre-wrap}
  .firmas{display:flex;justify-content:space-between;margin-top:60px} .firmas div{border-top:1px solid #111;width:40%;text-align:center;padding-top:4px;color:#555}
  @media print{body{margin:12mm}}
</style></head><body>
<div class="top"><div><h1>ORDEN DE TRABAJO</h1><div class="sub">${EMPRESA}</div></div>
<div><div class="nro">${nro(o.numero)}</div><div class="sub">Emitida ${fmtF(o.fecha)}</div></div></div>
<div class="grid">
  <div><div class="k">Labor</div><div class="v">${o.tipo}</div></div>
  <div><div class="k">Fecha prevista</div><div class="v">${fmtF(o.fecha_prevista) || "—"}</div></div>
  <div><div class="k">Lote</div><div class="v">${l?.nombre || "—"}</div></div>
  <div><div class="k">Superficie</div><div class="v">${o.hectareas != null ? fmt(o.hectareas) + " ha" : "—"}</div></div>
  <div><div class="k">Cultivo</div><div class="v">${o.cultivo || "—"}</div></div>
  <div><div class="k">Contratista</div><div class="v">${p?.razon_social || "—"}</div></div>
  ${o.volumen_caldo ? `<div><div class="k">Volumen de caldo</div><div class="v">${fmt(o.volumen_caldo)} l/ha</div></div>` : ""}
</div>
${its.length ? `<table><thead><tr><th>Producto</th><th class="r">Dosis</th><th class="r">Total a usar</th></tr></thead><tbody>${filas}</tbody></table>` : ""}
${o.indicaciones ? `<div class="k" style="margin-top:14px">Indicaciones</div><div class="box">${String(o.indicaciones).replace(/</g, "&lt;")}</div>` : ""}
<div class="k" style="margin-top:14px">Observaciones del contratista (fecha y ha realizadas, sobrantes)</div><div class="box" style="min-height:70px"></div>
<div class="firmas"><div>Emite</div><div>Contratista</div></div>
<script>window.onload=()=>window.print()</script>
</body></html>`;
    const w = window.open("", "_blank");
    if (!w) { alert("El navegador bloqueó la ventana. Permití ventanas emergentes para este sitio."); return; }
    w.document.write(html);
    w.document.close();
  };

  // ── WhatsApp ──
  const whatsapp = async (o: any) => {
    const l = loteDe(o.lote_id);
    const p = provDe(o.contratista_id);
    const its = itemsDe(o.id);
    const cab = [
      `*ORDEN DE TRABAJO ${nro(o.numero)}* — ${EMPRESA}`,
      `*${o.tipo}* · Lote *${l?.nombre || "—"}*${o.hectareas != null ? ` · ${fmt(o.hectareas)} ha` : ""}${o.cultivo ? ` · ${o.cultivo}` : ""}`,
      o.fecha_prevista ? `Fecha prevista: ${fmtF(o.fecha_prevista)}` : "",
      o.volumen_caldo ? `Caldo: ${fmt(o.volumen_caldo)} l/ha` : "",
    ].filter(Boolean);
    const prods = its.map((it) => {
      const ins = insumoDe(it.insumo_id);
      const dosis = it.dosis_ha != null ? `${fmt(it.dosis_ha, 3)} ${ins?.unidad || ""}/ha` : "";
      const total = it.cantidad != null ? `total ${fmt(it.cantidad)} ${ins?.unidad || ""}` : "";
      return `• ${ins?.nombre || "—"}: ${[dosis, total].filter(Boolean).join(" → ")}`;
    });
    const texto = [cab.join("\n"), prods.join("\n"), o.indicaciones || ""].filter(Boolean).join("\n\n");
    // Teléfono del contratista en formato internacional (549 + característica + número).
    // Si no se puede armar con seguridad, WhatsApp abre para elegir el contacto.
    let d = String(p?.contacto_telefono || p?.telefono || "").replace(/\D/g, "");
    if (d.startsWith("549")) d = d.slice(3); else if (d.startsWith("54")) d = d.slice(2);
    d = d.replace(/^0/, "");
    if (d.length === 12) d = d.replace(/^(\d{2,4}?)15(\d{6,8})$/, (m, a, b) => ((a + b).length === 10 ? a + b : m));
    const telAR = d.length === 10 ? "549" + d : "";
    window.open(`https://wa.me/${telAR}?text=${encodeURIComponent(texto)}`, "_blank");
    if (o.estado === "pendiente") {
      await supabase.from("ordenes_trabajo").update({ estado: "enviada" }).eq("id", o.id);
      setRecargar((n) => n + 1);
    }
  };

  // ── marcar realizada → crea la labor ──
  const abrirRealizar = (o: any) => {
    setRealizar(o);
    setReal({
      fecha: o.fecha_prevista && o.fecha_prevista <= hoy() ? o.fecha_prevista : hoy(),
      hectareas: o.hectareas != null ? String(o.hectareas) : "",
      costo_ha: "",
      items: itemsDe(o.id).map((it) => ({ insumo_id: String(it.insumo_id), cantidad: it.cantidad != null ? String(it.cantidad) : "" })),
    });
  };

  const confirmarRealizada = async () => {
    const o = realizar;
    if (!o) return;
    if (!real.fecha) { alert("Poné la fecha en que se hizo."); return; }
    const faltan = real.items.filter((it) => Number(it.cantidad) > 0 && (stock[it.insumo_id] || 0) < Number(it.cantidad));
    if (faltan.length > 0) {
      const txt = faltan.map((it) => `• ${insumoDe(it.insumo_id)?.nombre}: hay ${fmt(stock[it.insumo_id] || 0)}, se usan ${fmt(Number(it.cantidad))}`).join("\n");
      if (!confirm(`Stock insuficiente:\n${txt}\n\nSi falta cargar el remito, cargalo después y el costo se recalcula solo.\n\n¿Crear la labor igual?`)) return;
    }
    setGuardando(true);
    const ha = real.hectareas ? Number(real.hectareas) : null;
    const costoTotal = real.costo_ha ? Number(real.costo_ha) * (ha || 1) : 0;
    const { data: labor, error } = await supabase.from("labores").insert([{
      Tipo: o.tipo, Lote_id: o.lote_id, Fecha: real.fecha, Costo_total: costoTotal, Cultivo_id: null,
      hectareas: ha, campania_id: o.campania_id || null,
      contratista_id: o.contratista_id || null, labor_propia: !o.contratista_id,
    }]).select().single();
    if (error) { setGuardando(false); alert("Error creando la labor: " + error.message); return; }
    const lote = loteDe(o.lote_id)?.nombre || "";
    const salidas = real.items.filter((it) => it.insumo_id && Number(it.cantidad) > 0).map((it) => ({
      insumo_id: it.insumo_id, tipo: "salida", cantidad: Number(it.cantidad), motivo: "labor",
      referencia_id: labor.id, fecha: real.fecha, observaciones: `Labor: ${o.tipo} - Lote: ${lote} - ${nro(o.numero)}`,
    }));
    if (salidas.length > 0) {
      const { error: e2 } = await supabase.from("stock_movimientos").insert(salidas);
      if (e2) alert("La labor se creó pero falló la salida de stock: " + e2.message);
    }
    await supabase.from("ordenes_trabajo").update({ estado: "realizada", labor_id: String(labor.id) }).eq("id", o.id);
    setGuardando(false);
    setRealizar(null);
    setRecargar((n) => n + 1);
  };

  // ── listas ──
  const visibles = useMemo(
    () => ordenes.filter((o) => filtro === "todas" || o.estado === "pendiente" || o.estado === "enviada"),
    [ordenes, filtro]);

  // ── estilos ──
  const card: React.CSSProperties = { background: "white", borderRadius: 12, boxShadow: "0 1px 4px rgba(0,0,0,0.06)", padding: 20, marginBottom: 20 };
  const th: React.CSSProperties = { textAlign: "left", padding: "10px 12px", fontSize: 11, color: "#888", fontWeight: 700, letterSpacing: 0.5, borderBottom: "1px solid #eee", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { padding: "10px 12px", fontSize: 13, borderBottom: "1px solid #f3f3f3", verticalAlign: "top" };
  const btn: React.CSSProperties = { padding: "6px 10px", borderRadius: 6, border: "1px solid #ddd", background: "white", fontSize: 12, cursor: "pointer", whiteSpace: "nowrap", color: "#333", textDecoration: "none" };
  const btnDark: React.CSSProperties = { ...btn, background: "#0f1f17", color: "white", border: "none" };
  const input: React.CSSProperties = { width: "100%", padding: "9px 11px", borderRadius: 8, border: "1px solid #e0e0e0", marginTop: 5, fontSize: 13, boxSizing: "border-box" };
  const lbl: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: "#666", letterSpacing: 0.4 };
  const chip = (estado: string) => {
    const m: Record<string, [string, string, string]> = {
      pendiente: ["Pendiente", "#f0f0f0", "#555"], enviada: ["Enviada", "#e3f2fd", "#1565c0"],
      realizada: ["Realizada", "#e8f5e9", "#2e7d32"], anulada: ["Anulada", "#ffebee", "#c62828"],
    };
    const [t, bg, c] = m[estado] || [estado, "#eee", "#555"];
    return <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 99, background: bg, color: c }}>{t}</span>;
  };
  const icono = (t: string) => (t === "Pulverización" ? "💧" : t === "Siembra" ? "🌱" : t === "Fertilización" ? "🧪" : t === "Cosecha" ? "🌾" : "🚜");

  return (
    <div style={{ maxWidth: 1150, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 20, gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>📝 Órdenes de trabajo</h1>
          <p style={{ margin: "4px 0 0", color: "#888", fontSize: 14 }}>
            Armá la orden, mandala al contratista y, cuando la haga, marcala realizada: se crea la labor con sus insumos.
          </p>
        </div>
        {!form && !errorTabla && <button onClick={abrirNueva} style={{ ...btnDark, padding: "10px 18px", fontSize: 14, fontWeight: 700 }}>+ Nueva orden</button>}
      </div>

      {errorTabla && (
        <div style={{ ...card, background: "#fff8e1" }}>
          ⚠️ Falta correr en Supabase el SQL <strong>20261103_ordenes_trabajo.sql</strong> (crea las tablas de órdenes).
        </div>
      )}

      {/* ══════════ FORMULARIO ══════════ */}
      {form && (
        <div style={card}>
          <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 14 }}>{form.id ? "Editar orden" : "Nueva orden"}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14 }}>
            <div><div style={lbl}>LABOR *</div>
              <select value={form.tipo} onChange={(e) => setF({ tipo: e.target.value })} style={input}>
                {TIPOS.map((t) => <option key={t}>{t}</option>)}
              </select></div>
            <div><div style={lbl}>FECHA PREVISTA</div>
              <input type="date" value={form.fecha_prevista} onChange={(e) => setF({ fecha_prevista: e.target.value })} style={input} /></div>
            <div><div style={lbl}>LOTE *</div>
              <select value={form.lote_id} onChange={(e) => elegirLote(e.target.value)} style={input}>
                <option value="">Seleccionar</option>
                {lotes.map((l) => <option key={l.id} value={l.id}>{l.nombre}{l.hectareas ? ` — ${l.hectareas} ha` : ""}</option>)}
              </select></div>
            <div><div style={lbl}>HECTÁREAS</div>
              <input type="number" value={form.hectareas} onChange={(e) => setF({ hectareas: e.target.value, items: recalcularTotales(form.items, e.target.value) })} style={input} /></div>
            <div><div style={lbl}>CULTIVO</div>
              <input value={form.cultivo} onChange={(e) => setF({ cultivo: e.target.value })} style={input} placeholder="Ej: Maíz" /></div>
            <div><div style={lbl}>CONTRATISTA</div>
              <select value={form.contratista_id} onChange={(e) => setF({ contratista_id: e.target.value })} style={input}>
                <option value="">— Labor propia —</option>
                {proveedores.map((p) => <option key={p.id} value={p.id}>{p.razon_social}</option>)}
              </select></div>
            <div><div style={lbl}>CAMPAÑA</div>
              <select value={form.campania_id} onChange={(e) => setF({ campania_id: e.target.value })} style={input}>
                <option value="">Automática{campaniaDeFecha(form.fecha_prevista || hoy()) ? ` (${campaniaDeFecha(form.fecha_prevista || hoy())?.nombre})` : ""}</option>
                {campanias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select></div>
            {form.tipo === "Pulverización" && (
              <div><div style={lbl}>VOLUMEN DE CALDO (l/ha)</div>
                <input type="number" value={form.volumen_caldo} onChange={(e) => setF({ volumen_caldo: e.target.value })} style={input} placeholder="Ej: 80" /></div>
            )}
          </div>

          {/* Insumos */}
          <div style={{ borderTop: "1px solid #f0f0f0", marginTop: 18, paddingTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>Insumos</div>
              <div style={{ display: "flex", gap: 8 }}>
                {form.lote_id && loteDe(form.lote_id)?.plan_id && <button onClick={traerDelPlan} style={btn}>📋 Traer del plan del lote</button>}
                <button onClick={() => setF({ items: [...form.items, { insumo_id: "", dosis_ha: "", cantidad: "" }] })} style={btn}>+ Agregar insumo</button>
              </div>
            </div>
            {form.items.length === 0 && <div style={{ color: "#aaa", fontSize: 13 }}>Sin insumos.</div>}
            {form.items.length > 0 && (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr><th style={th}>PRODUCTO</th><th style={th}>DOSIS / HA</th><th style={th}>TOTAL</th><th style={th}>STOCK</th><th style={th}></th></tr></thead>
                <tbody>
                  {form.items.map((it, idx) => {
                    const ins = insumoDe(it.insumo_id);
                    const disp = stock[it.insumo_id] || 0;
                    const falta = it.insumo_id && Number(it.cantidad) > disp + 0.001;
                    const upd = (patch: Partial<Item>) => {
                      const items = [...form.items];
                      items[idx] = { ...items[idx], ...patch };
                      if (patch.dosis_ha !== undefined) items[idx] = recalcularTotales([items[idx]], form.hectareas)[0];
                      setF({ items });
                    };
                    return (
                      <tr key={idx}>
                        <td style={{ ...td, minWidth: 220 }}>
                          <select value={it.insumo_id} onChange={(e) => upd({ insumo_id: e.target.value })} style={{ ...input, marginTop: 0 }}>
                            <option value="">Seleccionar</option>
                            {insumos.map((i) => <option key={i.id} value={i.id}>{i.nombre} ({i.unidad})</option>)}
                          </select>
                        </td>
                        <td style={{ ...td, width: 140 }}>
                          <input type="number" value={it.dosis_ha} onChange={(e) => upd({ dosis_ha: e.target.value })} style={{ ...input, marginTop: 0 }} placeholder={ins?.unidad ? `${ins.unidad}/ha` : "/ha"} />
                        </td>
                        <td style={{ ...td, width: 140 }}>
                          <input type="number" value={it.cantidad} onChange={(e) => upd({ cantidad: e.target.value })} style={{ ...input, marginTop: 0 }} placeholder={ins?.unidad || ""} />
                        </td>
                        <td style={{ ...td, whiteSpace: "nowrap", color: falta ? "#c62828" : "#888", fontWeight: falta ? 700 : 400 }}>
                          {it.insumo_id ? `${fmt(disp)} ${ins?.unidad || ""}` : ""}{falta ? " ⚠️" : ""}
                        </td>
                        <td style={td}>
                          <button onClick={() => setF({ items: form.items.filter((_, i) => i !== idx) })} style={{ ...btn, color: "#c62828" }}>✕</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div style={{ marginTop: 14 }}>
            <div style={lbl}>INDICACIONES PARA EL CONTRATISTA</div>
            <textarea value={form.indicaciones} onChange={(e) => setF({ indicaciones: e.target.value })} style={{ ...input, height: 80, resize: "vertical" }}
              placeholder="Ej: orden de carga, pastillas, viento máximo, aplicar después de las 17 h, banderillero…" />
          </div>

          <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
            <button onClick={guardar} disabled={guardando} style={{ ...btnDark, padding: "10px 20px", fontSize: 14, fontWeight: 700, opacity: guardando ? 0.6 : 1 }}>
              {guardando ? "Guardando…" : "💾 Guardar orden"}
            </button>
            <button onClick={() => setForm(null)} style={{ ...btn, padding: "10px 20px", fontSize: 14 }}>Cancelar</button>
          </div>
        </div>
      )}

      {/* ══════════ LISTA ══════════ */}
      {!form && !errorTabla && (
        <div style={card}>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <button onClick={() => setFiltro("activas")} style={filtro === "activas" ? btnDark : btn}>Pendientes y enviadas</button>
            <button onClick={() => setFiltro("todas")} style={filtro === "todas" ? btnDark : btn}>Todas</button>
          </div>
          {cargando ? (
            <div style={{ padding: 20, textAlign: "center", color: "#888" }}>Cargando…</div>
          ) : visibles.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "#888" }}>No hay órdenes {filtro === "activas" ? "pendientes" : ""}. Creá una con &ldquo;+ Nueva orden&rdquo;.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>
                <th style={th}>N°</th><th style={th}>FECHA PREV.</th><th style={th}>LABOR</th><th style={th}>LOTE</th><th style={th}>HA</th>
                <th style={th}>CONTRATISTA</th><th style={th}>INSUMOS</th><th style={th}>ESTADO</th><th style={th}></th>
              </tr></thead>
              <tbody>
                {visibles.map((o) => {
                  const its = itemsDe(o.id);
                  const activa = o.estado === "pendiente" || o.estado === "enviada";
                  return (
                    <tr key={o.id} style={{ opacity: o.estado === "anulada" ? 0.5 : 1 }}>
                      <td style={{ ...td, color: "#888" }}>{nro(o.numero)}</td>
                      <td style={td}>{fmtF(o.fecha_prevista)}</td>
                      <td style={{ ...td, fontWeight: 600 }}>{icono(o.tipo)} {o.tipo}</td>
                      <td style={td}>{loteDe(o.lote_id)?.nombre || "—"}</td>
                      <td style={td}>{o.hectareas != null ? fmt(o.hectareas) : ""}</td>
                      <td style={td}>{provDe(o.contratista_id)?.razon_social || <span style={{ color: "#999" }}>Propia</span>}</td>
                      <td style={{ ...td, fontSize: 12, color: "#666" }}>
                        {its.map((it) => {
                          const ins = insumoDe(it.insumo_id);
                          return <div key={it.id}>{ins?.nombre} · {it.dosis_ha != null ? `${fmt(it.dosis_ha, 3)} ${ins?.unidad || ""}/ha` : `${fmt(it.cantidad)} ${ins?.unidad || ""}`}</div>;
                        })}
                      </td>
                      <td style={td}>
                        {chip(o.estado)}
                        {o.labor_id && <div><Link href={`/agricultura/labores-por-lote/editar/${o.labor_id}`} style={{ fontSize: 11, color: "#1565c0" }}>ver labor</Link></div>}
                      </td>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                          <button onClick={() => imprimir(o)} style={btn} title="Imprimir o guardar como PDF">🖨️ PDF</button>
                          {activa && <button onClick={() => whatsapp(o)} style={{ ...btn, background: "#25d366", color: "white", border: "none" }}>WhatsApp</button>}
                          {activa && <button onClick={() => abrirEditar(o)} style={btn}>✏️</button>}
                          {activa && <button onClick={() => abrirRealizar(o)} style={{ ...btn, background: "#2e7d32", color: "white", border: "none" }}>✓ Realizada</button>}
                          {activa && <button onClick={() => cambiarEstado(o, "anulada")} style={{ ...btn, color: "#c62828" }}>Anular</button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ══════════ MODAL: MARCAR REALIZADA ══════════ */}
      {realizar && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "white", borderRadius: 12, padding: 24, width: "100%", maxWidth: 620, maxHeight: "90vh", overflowY: "auto" }}>
            <div style={{ fontWeight: 800, fontSize: 17 }}>✓ {nro(realizar.numero)} realizada</div>
            <div style={{ color: "#888", fontSize: 13, margin: "4px 0 14px" }}>
              {realizar.tipo} · {loteDe(realizar.lote_id)?.nombre} · {provDe(realizar.contratista_id)?.razon_social || "propia"}.
              Corregí lo que realmente se usó: se crea la labor y los insumos salen del stock.
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
              <div><div style={lbl}>FECHA REAL *</div>
                <input type="date" value={real.fecha} onChange={(e) => setReal({ ...real, fecha: e.target.value })} style={input} /></div>
              <div><div style={lbl}>HA REALES</div>
                <input type="number" value={real.hectareas} onChange={(e) => setReal({ ...real, hectareas: e.target.value })} style={input} /></div>
              <div><div style={lbl}>COSTO $/HA (sin IVA)</div>
                <input type="number" value={real.costo_ha} onChange={(e) => setReal({ ...real, costo_ha: e.target.value })} style={input}
                  placeholder={realizar.contratista_id ? "del contratista" : "opcional"} /></div>
            </div>
            {real.items.length > 0 && (
              <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 14 }}>
                <thead><tr><th style={th}>INSUMO</th><th style={th}>CANTIDAD USADA</th><th style={th}>STOCK</th></tr></thead>
                <tbody>
                  {real.items.map((it, idx) => {
                    const ins = insumoDe(it.insumo_id);
                    const disp = stock[it.insumo_id] || 0;
                    return (
                      <tr key={idx}>
                        <td style={td}>{ins?.nombre}</td>
                        <td style={{ ...td, width: 170 }}>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <input type="number" value={it.cantidad} style={{ ...input, marginTop: 0 }}
                              onChange={(e) => { const items = [...real.items]; items[idx] = { ...items[idx], cantidad: e.target.value }; setReal({ ...real, items }); }} />
                            <span style={{ fontSize: 12, color: "#888" }}>{ins?.unidad}</span>
                          </div>
                        </td>
                        <td style={{ ...td, color: disp < Number(it.cantidad) ? "#c62828" : "#888" }}>{fmt(disp)} {ins?.unidad}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button onClick={confirmarRealizada} disabled={guardando} style={{ ...btnDark, background: "#2e7d32", padding: "10px 18px", fontSize: 14, fontWeight: 700, opacity: guardando ? 0.6 : 1 }}>
                {guardando ? "Creando…" : "Crear labor"}
              </button>
              <button onClick={() => setRealizar(null)} style={{ ...btn, padding: "10px 18px", fontSize: 14 }}>Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
