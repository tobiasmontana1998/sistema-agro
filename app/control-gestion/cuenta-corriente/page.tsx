"use client";

// ════════════════════════════════════════════════════════════════════════════
// CUENTA CORRIENTE DE PROVEEDORES (como en Finnegans)
// ----------------------------------------------------------------------------
// • Resumen: saldo de cada proveedor (facturas + ND − NC − pagos).
// • Comprobantes: cada factura con sus notas aplicadas, lo pagado, el saldo y
//   el estado (pendiente / parcial / cancelada / vencida). Las NC y ND que no
//   están aplicadas a ninguna factura se pueden aplicar desde acá.
// • Movimientos: el "mayor" del proveedor en orden de fecha, con saldo
//   acumulado, para comparar contra el resumen de cuenta que manda el proveedor.
// Los pagos se siguen cargando desde Gastos.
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

const fmt = (n: number) => (n || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtF = (d?: string | null) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "");
const hoy = new Date().toISOString().slice(0, 10);
const TOL = 0.5; // tolerancia en pesos para considerar cancelado

const esNC = (f: any) => (f.tipo_comprobante || "").includes("Nota de Cr");
const esND = (f: any) => (f.tipo_comprobante || "").includes("Nota de D");
const esNota = (f: any) => esNC(f) || esND(f);
const signo = (f: any) => (esNC(f) ? -1 : 1);
const tipoCorto = (f: any) => (esNC(f) ? "NC" : esND(f) ? "ND" : "FC");

type Tab = "comprobantes" | "movimientos";

export default function CuentaCorriente() {
  const [cargando, setCargando] = useState(true);
  const [recargar, setRecargar] = useState(0);
  const [proveedores, setProveedores] = useState<any[]>([]);
  const [facturas, setFacturas] = useState<any[]>([]);
  const [pagos, setPagos] = useState<any[]>([]);
  const [provId, setProvId] = useState("");
  const [tab, setTab] = useState<Tab>("comprobantes");
  const [soloPendientes, setSoloPendientes] = useState(true);
  const [buscar, setBuscar] = useState("");
  const [aplicando, setAplicando] = useState<string | null>(null); // id de la nota que se está aplicando
  const [destino, setDestino] = useState("");

  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get("proveedor");
    if (p) setProvId(p);
  }, []);

  useEffect(() => {
    const cargar = async () => {
      setCargando(true);
      const [provs, facts, pags] = await Promise.all([
        traerTodo(() => supabase.from("proveedores").select("id, razon_social, cuit").order("razon_social")),
        traerTodo(() => supabase.from("facturas")
          .select("id, Fecha, Fecha_vencimiento, Numero_factura, tipo_comprobante, Concepto, Monto, moneda, monto_usd, dolar, proveedor_id, factura_original_id, pagada")
          .order("Fecha", { ascending: true }).order("id")),
        traerTodo(() => supabase.from("pagos_facturas").select("id, factura_id, monto, fecha").order("id")),
      ]);
      setProveedores(provs || []);
      setFacturas(facts || []);
      setPagos(pags || []);
      setCargando(false);
    };
    cargar();
  }, [recargar]);

  // ── índices ──
  const pagosPor = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const p of pagos) (m[String(p.factura_id)] ||= []).push(p);
    return m;
  }, [pagos]);
  const factPorId = useMemo(() => Object.fromEntries(facturas.map((f) => [String(f.id), f])), [facturas]);
  const notasDe = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const f of facturas) if (f.factura_original_id && factPorId[String(f.factura_original_id)]) (m[String(f.factura_original_id)] ||= []).push(f);
    return m;
  }, [facturas, factPorId]);
  const pagado = (id: string) => (pagosPor[String(id)] || []).reduce((a, p) => a + Number(p.monto || 0), 0);

  // Comprobante "raíz": factura, o nota que no está aplicada a una factura existente.
  const esRaiz = (f: any) => !(f.factura_original_id && factPorId[String(f.factura_original_id)]);

  const resumenRaiz = (f: any) => {
    const notas = notasDe[String(f.id)] || [];
    const total = signo(f) * Number(f.Monto || 0) + notas.reduce((a, n) => a + signo(n) * Number(n.Monto || 0), 0);
    const pag = pagado(f.id) + notas.reduce((a, n) => a + pagado(n.id), 0);
    const saldo = total - pag;
    let estado: "cancelada" | "a_favor" | "parcial" | "vencida" | "pendiente";
    if (saldo < -TOL) estado = "a_favor";
    else if (saldo <= TOL) estado = "cancelada";
    else if (f.Fecha_vencimiento && String(f.Fecha_vencimiento).slice(0, 10) < hoy) estado = "vencida";
    else if (pag > TOL) estado = "parcial";
    else estado = "pendiente";
    return { notas, total, pag, saldo, estado };
  };

  // ── resumen por proveedor ──
  const resumenProv = useMemo(() => {
    const r: Record<string, { facturado: number; notas: number; pagado: number; saldo: number; pendientes: number; vencido: number; sinAplicar: number }> = {};
    for (const f of facturas) {
      const k = String(f.proveedor_id);
      r[k] ||= { facturado: 0, notas: 0, pagado: 0, saldo: 0, pendientes: 0, vencido: 0, sinAplicar: 0 };
      if (esNota(f)) r[k].notas += signo(f) * Number(f.Monto || 0);
      else r[k].facturado += Number(f.Monto || 0);
      r[k].pagado += pagado(f.id);
      if (esRaiz(f)) {
        const s = resumenRaiz(f);
        if (s.saldo > TOL) r[k].pendientes += 1;
        if (s.estado === "vencida") r[k].vencido += s.saldo;
        if (esNC(f) && s.saldo < -TOL) r[k].sinAplicar += 1;
      }
    }
    for (const k of Object.keys(r)) r[k].saldo = r[k].facturado + r[k].notas - r[k].pagado;
    return r;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facturas, pagos]);

  const provSel = proveedores.find((p) => String(p.id) === String(provId));
  const factsProv = facturas.filter((f) => String(f.proveedor_id) === String(provId));
  const raices = factsProv.filter(esRaiz)
    .map((f) => ({ f, ...resumenRaiz(f) }))
    .sort((a, b) => String(b.f.Fecha || "").localeCompare(String(a.f.Fecha || "")));
  const raicesVisibles = raices.filter((r) => !soloPendientes || Math.abs(r.saldo) > TOL);
  const facturasPendientes = raices.filter((r) => !esNota(r.f) && r.saldo > TOL);

  // ── movimientos (mayor del proveedor) ──
  const movimientos = useMemo(() => {
    if (!provId) return [];
    const ids = new Set(factsProv.map((f) => String(f.id)));
    const movs: any[] = [];
    for (const f of factsProv) {
      const debe = esNC(f) ? 0 : Number(f.Monto || 0);
      const haber = esNC(f) ? Number(f.Monto || 0) : 0;
      const orig = f.factura_original_id ? factPorId[String(f.factura_original_id)] : null;
      movs.push({
        fecha: String(f.Fecha || "").slice(0, 10), orden: 0, tipo: tipoCorto(f), numero: f.Numero_factura,
        detalle: (orig ? `Aplicada a ${orig.Numero_factura}` : "") + (f.Concepto ? `${orig ? " · " : ""}${String(f.Concepto).slice(0, 50)}` : ""),
        usd: f.moneda === "USD" ? Number(f.monto_usd || 0) : null, debe, haber, facturaId: f.id,
      });
    }
    for (const p of pagos) {
      if (!ids.has(String(p.factura_id))) continue;
      const f = factPorId[String(p.factura_id)];
      movs.push({
        fecha: String(p.fecha || "").slice(0, 10), orden: 1, tipo: "PAGO", numero: "",
        detalle: `Aplicado a ${tipoCorto(f)} ${f?.Numero_factura || ""}`, usd: null, debe: 0, haber: Number(p.monto || 0), facturaId: f?.id,
      });
    }
    movs.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.orden - b.orden);
    let s = 0;
    for (const m of movs) { s += m.debe - m.haber; m.saldo = s; }
    return movs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provId, facturas, pagos]);

  // ── acciones ──
  const actualizarPagada = async (ids: string[]) => {
    // vuelve a leer y marca "pagada" según el saldo real de cada raíz
    const { data: facts } = await supabase.from("facturas").select("id, Monto, tipo_comprobante, factura_original_id").eq("proveedor_id", provId);
    const pags = await traerTodo(() => supabase.from("pagos_facturas").select("factura_id, monto").order("id"));
    const pg: Record<string, number> = {};
    for (const p of pags || []) pg[String(p.factura_id)] = (pg[String(p.factura_id)] || 0) + Number(p.monto || 0);
    const byId = Object.fromEntries((facts || []).map((f: any) => [String(f.id), f]));
    for (const id of ids) {
      const f = byId[id];
      if (!f) continue;
      const raiz = f.factura_original_id && byId[String(f.factura_original_id)] ? byId[String(f.factura_original_id)] : f;
      const notas = (facts || []).filter((n: any) => String(n.factura_original_id) === String(raiz.id));
      const total = signo(raiz) * Number(raiz.Monto || 0) + notas.reduce((a: number, n: any) => a + signo(n) * Number(n.Monto || 0), 0);
      const pag = (pg[String(raiz.id)] || 0) + notas.reduce((a: number, n: any) => a + (pg[String(n.id)] || 0), 0);
      const cancelada = total - pag <= TOL;
      const grupo = [raiz.id, ...notas.map((n: any) => n.id)];
      await supabase.from("facturas").update({ pagada: cancelada }).in("id", grupo);
    }
  };

  const aplicarNota = async (notaId: string) => {
    if (!destino) { alert("Elegí la factura"); return; }
    const { error } = await supabase.from("facturas").update({ factura_original_id: destino }).eq("id", notaId);
    if (error) { alert("Error: " + error.message); return; }
    await actualizarPagada([String(notaId), String(destino)]);
    setAplicando(null); setDestino("");
    setRecargar((n) => n + 1);
  };

  const desaplicarNota = async (nota: any) => {
    if (!confirm(`¿Desaplicar la ${tipoCorto(nota)} ${nota.Numero_factura}? Queda como comprobante suelto en la cuenta corriente.`)) return;
    const origen = String(nota.factura_original_id);
    const { error } = await supabase.from("facturas").update({ factura_original_id: null }).eq("id", nota.id);
    if (error) { alert("Error: " + error.message); return; }
    await actualizarPagada([String(nota.id), origen]);
    setRecargar((n) => n + 1);
  };

  const descargarCSV = () => {
    const filas = [["Fecha", "Tipo", "Comprobante", "Detalle", "USD", "Debe", "Haber", "Saldo"]];
    for (const m of movimientos) filas.push([fmtF(m.fecha), m.tipo, m.numero, m.detalle, m.usd != null ? String(m.usd) : "", m.debe.toFixed(2), m.haber.toFixed(2), m.saldo.toFixed(2)]);
    const csv = filas.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `cuenta-corriente-${(provSel?.razon_social || "proveedor").replace(/[^\w]+/g, "_")}.csv`;
    a.click();
  };

  // ── estilos ──
  const card: React.CSSProperties = { background: "white", borderRadius: 12, boxShadow: "0 1px 4px rgba(0,0,0,0.06)", padding: 20, marginBottom: 20 };
  const th: React.CSSProperties = { textAlign: "left", padding: "10px 12px", fontSize: 11, color: "#888", fontWeight: 700, letterSpacing: 0.5, borderBottom: "1px solid #eee", whiteSpace: "nowrap" };
  const thR: React.CSSProperties = { ...th, textAlign: "right" };
  const td: React.CSSProperties = { padding: "9px 12px", fontSize: 13, borderBottom: "1px solid #f3f3f3", verticalAlign: "top" };
  const tdR: React.CSSProperties = { ...td, textAlign: "right", whiteSpace: "nowrap" };
  const btn: React.CSSProperties = { padding: "5px 10px", borderRadius: 6, border: "1px solid #ddd", background: "white", fontSize: 12, cursor: "pointer", textDecoration: "none", color: "#333", whiteSpace: "nowrap" };
  const input: React.CSSProperties = { padding: "8px 10px", borderRadius: 8, border: "1px solid #e0e0e0", fontSize: 13 };
  const tabBtn = (t: Tab): React.CSSProperties => ({
    padding: "8px 16px", borderRadius: 8, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600,
    background: tab === t ? "#0f1f17" : "#f0f0f0", color: tab === t ? "white" : "#555",
  });
  const chip = (estado: string) => {
    const map: Record<string, [string, string, string]> = {
      cancelada: ["Cancelada", "#e8f5e9", "#2e7d32"],
      a_favor: ["A favor", "#e3f2fd", "#1565c0"],
      parcial: ["Parcial", "#fff8e1", "#f57f17"],
      vencida: ["Vencida", "#ffebee", "#c62828"],
      pendiente: ["Pendiente", "#f0f0f0", "#666"],
    };
    const [txt, bg, col] = map[estado];
    return <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 99, background: bg, color: col }}>{txt}</span>;
  };

  const listaProv = proveedores
    .filter((p) => resumenProv[String(p.id)])
    .filter((p) => !buscar || (p.razon_social || "").toLowerCase().includes(buscar.toLowerCase()) || (p.cuit || "").includes(buscar))
    .map((p) => ({ p, r: resumenProv[String(p.id)] }))
    .sort((a, b) => b.r.saldo - a.r.saldo);
  const totalDeuda = listaProv.reduce((a, x) => a + Math.max(x.r.saldo, 0), 0);
  const totalVencido = listaProv.reduce((a, x) => a + x.r.vencido, 0);

  return (
    <div style={{ maxWidth: 1200, margin: "0 auto" }}>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>📑 Cuenta corriente de proveedores</h1>
        <p style={{ margin: "4px 0 0", color: "#888", fontSize: 14 }}>
          Saldo de cada proveedor con sus facturas, notas de crédito/débito y pagos. Todo en pesos.
          Los pagos se cargan desde <Link href="/control-gestion/gastos" style={{ color: "#1565c0" }}>Gastos</Link>.
        </p>
      </div>

      {cargando ? (
        <div style={{ ...card, textAlign: "center", color: "#888" }}>Cargando…</div>
      ) : !provId ? (
        // ══════════ RESUMEN POR PROVEEDOR ══════════
        <div style={card}>
          <div style={{ display: "flex", gap: 24, flexWrap: "wrap", marginBottom: 16, alignItems: "flex-end" }}>
            <div>
              <div style={{ fontSize: 11, color: "#888", fontWeight: 600 }}>DEUDA TOTAL CON PROVEEDORES</div>
              <div style={{ fontSize: 24, fontWeight: 800 }}>${fmt(totalDeuda)}</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "#888", fontWeight: 600 }}>VENCIDO</div>
              <div style={{ fontSize: 24, fontWeight: 800, color: totalVencido > TOL ? "#c62828" : "#2e7d32" }}>${fmt(totalVencido)}</div>
            </div>
            <input placeholder="Buscar proveedor o CUIT…" value={buscar} onChange={(e) => setBuscar(e.target.value)} style={{ ...input, marginLeft: "auto", minWidth: 240 }} />
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>
              <th style={th}>PROVEEDOR</th><th style={thR}>FACTURADO</th><th style={thR}>NC / ND</th><th style={thR}>PAGADO</th>
              <th style={thR}>SALDO</th><th style={thR}>VENCIDO</th><th style={th}>PEND.</th><th style={th}></th>
            </tr></thead>
            <tbody>
              {listaProv.map(({ p, r }) => (
                <tr key={p.id} style={{ cursor: "pointer" }} onClick={() => setProvId(String(p.id))}>
                  <td style={{ ...td, fontWeight: 600 }}>
                    {p.razon_social}
                    {r.sinAplicar > 0 && <span style={{ marginLeft: 8, fontSize: 11, color: "#1565c0" }}>· {r.sinAplicar} NC sin aplicar</span>}
                  </td>
                  <td style={tdR}>${fmt(r.facturado)}</td>
                  <td style={{ ...tdR, color: "#888" }}>{Math.abs(r.notas) > TOL ? `${r.notas > 0 ? "+" : "−"}$${fmt(Math.abs(r.notas))}` : "—"}</td>
                  <td style={tdR}>${fmt(r.pagado)}</td>
                  <td style={{ ...tdR, fontWeight: 700, color: r.saldo > TOL ? "#c62828" : r.saldo < -TOL ? "#1565c0" : "#2e7d32" }}>
                    {r.saldo < -TOL ? `a favor $${fmt(-r.saldo)}` : `$${fmt(r.saldo)}`}
                  </td>
                  <td style={{ ...tdR, color: r.vencido > TOL ? "#c62828" : "#bbb" }}>{r.vencido > TOL ? `$${fmt(r.vencido)}` : "—"}</td>
                  <td style={{ ...td, color: "#888" }}>{r.pendientes || "—"}</td>
                  <td style={td}><span style={btn}>Ver →</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        // ══════════ DETALLE DE UN PROVEEDOR ══════════
        <>
          <div style={{ ...card, display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
            <button onClick={() => { setProvId(""); setAplicando(null); }} style={btn}>← Todos</button>
            <div>
              <div style={{ fontSize: 18, fontWeight: 800 }}>{provSel?.razon_social}</div>
              <div style={{ fontSize: 12, color: "#888" }}>CUIT {provSel?.cuit}</div>
            </div>
            {(() => {
              const r = resumenProv[String(provId)] || { facturado: 0, notas: 0, pagado: 0, saldo: 0, vencido: 0 };
              return (
                <div style={{ display: "flex", gap: 24, marginLeft: "auto", flexWrap: "wrap" }}>
                  <div><div style={{ fontSize: 11, color: "#888" }}>FACTURADO</div><div style={{ fontWeight: 700 }}>${fmt(r.facturado)}</div></div>
                  <div><div style={{ fontSize: 11, color: "#888" }}>NC / ND</div><div style={{ fontWeight: 700 }}>{r.notas >= 0 ? "+" : "−"}${fmt(Math.abs(r.notas))}</div></div>
                  <div><div style={{ fontSize: 11, color: "#888" }}>PAGADO</div><div style={{ fontWeight: 700 }}>${fmt(r.pagado)}</div></div>
                  <div><div style={{ fontSize: 11, color: "#888" }}>SALDO</div>
                    <div style={{ fontWeight: 800, fontSize: 18, color: r.saldo > TOL ? "#c62828" : r.saldo < -TOL ? "#1565c0" : "#2e7d32" }}>
                      {r.saldo < -TOL ? `a favor $${fmt(-r.saldo)}` : `$${fmt(r.saldo)}`}
                    </div>
                  </div>
                  {r.vencido > TOL && <div><div style={{ fontSize: 11, color: "#888" }}>VENCIDO</div><div style={{ fontWeight: 700, color: "#c62828" }}>${fmt(r.vencido)}</div></div>}
                </div>
              );
            })()}
          </div>

          <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
            <button style={tabBtn("comprobantes")} onClick={() => setTab("comprobantes")}>Comprobantes</button>
            <button style={tabBtn("movimientos")} onClick={() => setTab("movimientos")}>Movimientos</button>
            {tab === "comprobantes" && (
              <label style={{ marginLeft: 12, fontSize: 13, display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
                <input type="checkbox" checked={soloPendientes} onChange={(e) => setSoloPendientes(e.target.checked)} /> Solo con saldo
              </label>
            )}
            {tab === "movimientos" && <button onClick={descargarCSV} style={{ ...btn, marginLeft: "auto" }}>⬇ Descargar (Excel)</button>}
          </div>

          {tab === "comprobantes" && (
            <div style={card}>
              {raicesVisibles.length === 0 ? (
                <div style={{ padding: 20, textAlign: "center", color: "#2e7d32", fontWeight: 600 }}>✅ No hay comprobantes con saldo</div>
              ) : (
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr>
                    <th style={th}>FECHA</th><th style={th}>VTO.</th><th style={th}>COMPROBANTE</th><th style={thR}>IMPORTE</th>
                    <th style={thR}>NC / ND</th><th style={thR}>PAGADO</th><th style={thR}>SALDO</th><th style={th}>ESTADO</th><th style={th}></th>
                  </tr></thead>
                  <tbody>
                    {raicesVisibles.map(({ f, notas, pag, saldo, estado }) => {
                      const notasNeto = notas.reduce((a, n) => a + signo(n) * Number(n.Monto || 0), 0);
                      const suelta = esNota(f);
                      return (
                        <React.Fragment key={f.id}>
                          <tr style={{ background: suelta ? "#f7fbff" : "white" }}>
                            <td style={td}>{fmtF(f.Fecha)}</td>
                            <td style={{ ...td, color: estado === "vencida" ? "#c62828" : "#888" }}>{fmtF(f.Fecha_vencimiento)}</td>
                            <td style={td}>
                              <strong>{tipoCorto(f)}</strong> {f.Numero_factura}
                              {f.moneda === "USD" && f.monto_usd ? <span style={{ color: "#888", fontSize: 11 }}> · USD {fmt(Number(f.monto_usd))}</span> : null}
                              {f.Concepto && <div style={{ fontSize: 11, color: "#999" }}>{String(f.Concepto).slice(0, 60)}</div>}
                            </td>
                            <td style={tdR}>{esNC(f) ? "−" : ""}${fmt(Number(f.Monto || 0))}</td>
                            <td style={{ ...tdR, color: "#888" }}>{notas.length ? `${notasNeto >= 0 ? "+" : "−"}$${fmt(Math.abs(notasNeto))}` : "—"}</td>
                            <td style={tdR}>{pag > TOL ? `$${fmt(pag)}` : "—"}</td>
                            <td style={{ ...tdR, fontWeight: 700, color: saldo > TOL ? "#c62828" : saldo < -TOL ? "#1565c0" : "#2e7d32" }}>
                              {saldo < -TOL ? `−$${fmt(-saldo)}` : `$${fmt(Math.max(saldo, 0))}`}
                            </td>
                            <td style={td}>{chip(estado)}</td>
                            <td style={{ ...td, whiteSpace: "nowrap" }}>
                              {suelta && (
                                <button onClick={() => { setAplicando(aplicando === f.id ? null : f.id); setDestino(""); }}
                                  style={{ ...btn, background: "#1565c0", color: "white", border: "none", marginRight: 6 }}>
                                  Aplicar a factura
                                </button>
                              )}
                              <Link href={`/control-gestion/facturas?id=${f.id}`} style={btn}>Abrir</Link>
                            </td>
                          </tr>
                          {suelta && aplicando === f.id && (
                            <tr style={{ background: "#e3f2fd" }}>
                              <td colSpan={9} style={{ ...td, padding: "10px 12px 12px 40px" }}>
                                <div style={{ fontSize: 12, marginBottom: 6 }}>
                                  ¿A qué factura corresponde esta {tipoCorto(f)}? Mirá el &ldquo;Comprobante asociado&rdquo; impreso en la nota.
                                  {esND(f) && " Si es por diferencia de cambio y no nombra ninguna factura, podés dejarla suelta."}
                                </div>
                                {facturasPendientes.length === 0 && !esND(f) ? (
                                  <div style={{ fontSize: 12, color: "#888" }}>Este proveedor no tiene facturas con saldo pendiente.</div>
                                ) : (
                                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                    <select value={destino} onChange={(e) => setDestino(e.target.value)} style={{ ...input, minWidth: 360 }}>
                                      <option value="">Elegí la factura…</option>
                                      {(esND(f) ? raices.filter((r) => !esNota(r.f)) : facturasPendientes).map((r) => (
                                        <option key={r.f.id} value={r.f.id}>
                                          {fmtF(r.f.Fecha)} · {r.f.Numero_factura} · saldo ${fmt(r.saldo)}
                                          {r.f.moneda === "USD" && r.f.monto_usd ? ` · USD ${fmt(Number(r.f.monto_usd))}` : ""}
                                        </option>
                                      ))}
                                    </select>
                                    <button onClick={() => aplicarNota(f.id)} style={{ ...btn, background: "#2e7d32", color: "white", border: "none" }}>✓ Aplicar</button>
                                    <button onClick={() => setAplicando(null)} style={btn}>Cancelar</button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                          {notas.map((n) => (
                            <tr key={n.id} style={{ background: "#fafafa" }}>
                              <td style={{ ...td, color: "#999", fontSize: 12 }}>{fmtF(n.Fecha)}</td>
                              <td style={td}></td>
                              <td style={{ ...td, fontSize: 12, color: "#666", paddingLeft: 28 }}>↳ <strong>{tipoCorto(n)}</strong> {n.Numero_factura}
                                {n.Concepto && <span style={{ color: "#aaa" }}> · {String(n.Concepto).slice(0, 40)}</span>}
                              </td>
                              <td style={{ ...tdR, fontSize: 12, color: "#666" }}>{esNC(n) ? "−" : "+"}${fmt(Number(n.Monto || 0))}</td>
                              <td colSpan={4} style={td}></td>
                              <td style={{ ...td, whiteSpace: "nowrap" }}>
                                <button onClick={() => desaplicarNota(n)} style={{ ...btn, fontSize: 11, marginRight: 6 }}>Desaplicar</button>
                                <Link href={`/control-gestion/facturas?id=${n.id}`} style={{ ...btn, fontSize: 11 }}>Abrir</Link>
                              </td>
                            </tr>
                          ))}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {tab === "movimientos" && (
            <div style={card}>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 10 }}>
                Todos los movimientos en orden de fecha, con el saldo acumulado. Sirve para comparar contra el resumen de cuenta que te manda el proveedor.
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr>
                  <th style={th}>FECHA</th><th style={th}>TIPO</th><th style={th}>COMPROBANTE</th><th style={th}>DETALLE</th>
                  <th style={thR}>DEBE</th><th style={thR}>HABER</th><th style={thR}>SALDO</th>
                </tr></thead>
                <tbody>
                  {movimientos.map((m, i) => (
                    <tr key={i}>
                      <td style={td}>{fmtF(m.fecha)}</td>
                      <td style={{ ...td, fontWeight: 600, color: m.tipo === "PAGO" ? "#2e7d32" : m.tipo === "NC" ? "#1565c0" : "#333" }}>{m.tipo}</td>
                      <td style={td}>{m.facturaId ? <Link href={`/control-gestion/facturas?id=${m.facturaId}`} style={{ color: "#333" }}>{m.numero}</Link> : m.numero}</td>
                      <td style={{ ...td, fontSize: 12, color: "#888" }}>
                        {m.detalle}{m.usd ? ` · USD ${fmt(m.usd)}` : ""}
                      </td>
                      <td style={tdR}>{m.debe ? `$${fmt(m.debe)}` : ""}</td>
                      <td style={tdR}>{m.haber ? `$${fmt(m.haber)}` : ""}</td>
                      <td style={{ ...tdR, fontWeight: 700, color: m.saldo > TOL ? "#c62828" : m.saldo < -TOL ? "#1565c0" : "#2e7d32" }}>${fmt(m.saldo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
