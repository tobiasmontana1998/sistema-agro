"use client";

// ════════════════════════════════════════════════════════════════════════════
// STOCK DE INSUMOS
// ----------------------------------------------------------------------------
// • Listado: entradas, salidas y stock de cada insumo (a hoy o a una fecha).
// • Ficha del producto (tocando una fila): todos los movimientos en orden de
//   fecha — remito/proveedor/factura en las entradas, labor/lote en las
//   salidas — con el saldo acumulado y el costo de cada movimiento.
// ════════════════════════════════════════════════════════════════════════════

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// Supabase devuelve como máximo 1000 filas por consulta: se piden de a 1000.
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

const fmt = (n: number, dec = 2) => (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: dec });
const fmtF = (d?: string | null) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "s/f");
const esEntrada = (m: any) => m.tipo === "entrada";

type Ver = "con_stock" | "todos" | "negativos";

export default function StockPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [insumos, setInsumos] = useState<any[]>([]);
  const [movs, setMovs] = useState<any[]>([]);
  const [labores, setLabores] = useState<Record<string, any>>({});
  const [lotes, setLotes] = useState<Record<string, string>>({});
  const [remitos, setRemitos] = useState<Record<string, any>>({});
  const [proveedores, setProveedores] = useState<Record<string, string>>({});
  const [facturas, setFacturas] = useState<Record<string, string>>({});

  const [fechaCorte, setFechaCorte] = useState("");
  const [buscar, setBuscar] = useState("");
  const [ver, setVer] = useState<Ver>("con_stock");
  const [sel, setSel] = useState<string | null>(null); // insumo de la ficha

  useEffect(() => {
    const cargar = async () => {
      setLoading(true);
      const [ins, sm, labs, lts, rems, provs, facts] = await Promise.all([
        traerTodo(() => supabase.from("insumos").select("id, nombre, unidad, categoria, subcategoria").order("nombre")),
        traerTodo(() => supabase.from("stock_movimientos")
          .select("id, insumo_id, tipo, motivo, cantidad, fecha, referencia_id, remito_id, numero_remito, proveedor_id, factura_id, observaciones, costo_unit_usd, costo_origen")
          .order("id")),
        traerTodo(() => supabase.from("labores").select("id, Fecha, Tipo, Lote_id, numero").order("id")),
        traerTodo(() => supabase.from("lotes").select("id, nombre").order("id")),
        traerTodo(() => supabase.from("remitos").select("id, numero, numero_remito, fecha, proveedor_id, factura_id").order("id")),
        traerTodo(() => supabase.from("proveedores").select("id, razon_social").order("id")),
        traerTodo(() => supabase.from("facturas").select("id, Numero_factura").order("id")),
      ]);
      setInsumos(ins);
      setMovs(sm);
      setLabores(Object.fromEntries(labs.map((l: any) => [String(l.id), l])));
      setLotes(Object.fromEntries(lts.map((l: any) => [String(l.id), l.nombre])));
      setRemitos(Object.fromEntries(rems.map((r: any) => [String(r.id), r])));
      setProveedores(Object.fromEntries(provs.map((p: any) => [String(p.id), p.razon_social])));
      setFacturas(Object.fromEntries(facts.map((f: any) => [String(f.id), f.Numero_factura])));
      setLoading(false);
    };
    cargar();
    const p = new URLSearchParams(window.location.search).get("insumo");
    if (p) setSel(p);
  }, []);

  // Fecha efectiva: la del movimiento; si no tiene, la de la labor o del remito.
  const fechaDe = (m: any) =>
    String(m.fecha || (m.motivo === "labor" && labores[String(m.referencia_id)]?.Fecha) || remitos[String(m.remito_id)]?.fecha || "").slice(0, 10);

  const movsCorte = useMemo(
    () => (fechaCorte ? movs.filter((m) => { const f = fechaDe(m); return f && f <= fechaCorte; }) : movs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [movs, fechaCorte, labores, remitos]);

  // ── resumen por insumo ──
  const resumen = useMemo(() => {
    const r: Record<string, { ent: number; sal: number; n: number }> = {};
    for (const m of movsCorte) {
      const k = String(m.insumo_id);
      r[k] ||= { ent: 0, sal: 0, n: 0 };
      if (esEntrada(m)) r[k].ent += Number(m.cantidad || 0); else r[k].sal += Number(m.cantidad || 0);
      r[k].n += 1;
    }
    return r;
  }, [movsCorte]);

  const filas = insumos
    .map((i) => {
      const r = resumen[String(i.id)] || { ent: 0, sal: 0, n: 0 };
      return { ...i, ent: r.ent, sal: r.sal, n: r.n, stock: r.ent - r.sal };
    })
    .filter((i) => i.n > 0 || ver === "todos")
    .filter((i) => ver === "todos" || (ver === "con_stock" ? i.stock > 0.0001 : i.stock < -0.0001))
    .filter((i) => !buscar || `${i.nombre} ${i.categoria || ""} ${i.subcategoria || ""}`.toLowerCase().includes(buscar.toLowerCase()));
  const negativos = insumos.filter((i) => { const r = resumen[String(i.id)]; return r && r.ent - r.sal < -0.0001; }).length;

  // ── ficha (kardex) ──
  const insSel = insumos.find((i) => String(i.id) === String(sel));
  const ficha = useMemo(() => {
    if (!sel) return [];
    const lista = movsCorte
      .filter((m) => String(m.insumo_id) === String(sel))
      .map((m) => ({ ...m, f: fechaDe(m) }))
      .sort((a, b) => (a.f || "9999").localeCompare(b.f || "9999") || (esEntrada(a) === esEntrada(b) ? 0 : esEntrada(a) ? -1 : 1) || a.id - b.id);
    let saldo = 0;
    return lista.map((m) => {
      saldo += (esEntrada(m) ? 1 : -1) * Number(m.cantidad || 0);
      const rem = remitos[String(m.remito_id)];
      const facId = m.factura_id || rem?.factura_id;
      const lab = m.motivo === "labor" ? labores[String(m.referencia_id)] : null;
      let origen = "";
      let detalle: React.ReactNode = m.observaciones || "";
      if (esEntrada(m)) {
        const nroRem = rem?.numero_remito || m.numero_remito || (rem?.numero ? `R-${String(rem.numero).padStart(3, "0")}` : "");
        origen = nroRem ? `Remito ${nroRem}` : (m.motivo ? m.motivo[0].toUpperCase() + m.motivo.slice(1) : "Entrada");
        const prov = proveedores[String(m.proveedor_id || rem?.proveedor_id)] || "";
        detalle = (
          <>
            {prov}
            {facId
              ? <> · <Link href={`/control-gestion/facturas?id=${facId}`} onClick={(e) => e.stopPropagation()} style={{ color: "#1565c0" }}>Fact. {facturas[String(facId)] || ""}</Link></>
              : <> · <Link href="/control-gestion/pendientes" onClick={(e) => e.stopPropagation()} style={{ color: "#c62828" }}>sin factura</Link></>}
          </>
        );
      } else if (lab) {
        origen = `${lab.Tipo || "Labor"}${lab.numero ? ` L-${String(lab.numero).padStart(3, "0")}` : ""}`;
        detalle = (
          <span>Lote {lotes[String(lab.Lote_id)] || "—"}</span>
        );
      } else {
        origen = m.motivo ? m.motivo[0].toUpperCase() + m.motivo.slice(1) : "Salida";
      }
      // A dónde lleva tocar la fila: el remito (entrada) o la labor (salida)
      const nroParaEditar = m.numero_remito || rem?.numero_remito;
      const destino = esEntrada(m)
        ? (nroParaEditar ? `/agricultura/historial-remitos/editar/${encodeURIComponent(nroParaEditar)}` : "/agricultura/historial-remitos")
        : lab ? `/agricultura/labores-por-lote/editar/${lab.id}` : null;
      return { ...m, saldo, origen, detalle, destino };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, movsCorte, remitos, labores, lotes, proveedores, facturas]);

  const totEnt = ficha.filter(esEntrada).reduce((a, m) => a + Number(m.cantidad || 0), 0);
  const totSal = ficha.filter((m) => !esEntrada(m)).reduce((a, m) => a + Number(m.cantidad || 0), 0);
  const tuvoNegativo = ficha.some((m) => m.saldo < -0.0001);

  // ── estilos ──
  const card: React.CSSProperties = { background: "white", padding: 24, borderRadius: 12, boxShadow: "0 1px 4px rgba(0,0,0,0.06)", marginBottom: 20 };
  const input: React.CSSProperties = { padding: "9px 14px", borderRadius: 8, border: "1px solid #ddd", fontSize: 14 };
  const th: React.CSSProperties = { textAlign: "left", padding: "10px 12px", fontSize: 11, color: "#888", fontWeight: 700, letterSpacing: 0.5, borderBottom: "1px solid #eee", whiteSpace: "nowrap" };
  const thR: React.CSSProperties = { ...th, textAlign: "right" };
  const td: React.CSSProperties = { padding: "9px 12px", fontSize: 13, borderBottom: "1px solid #f3f3f3" };
  const tdR: React.CSSProperties = { ...td, textAlign: "right", whiteSpace: "nowrap" };
  const btn = (activo: boolean): React.CSSProperties => ({
    padding: "7px 12px", borderRadius: 8, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600,
    background: activo ? "#0f1f17" : "#f0f0f0", color: activo ? "white" : "#555",
  });
  const categoriaColor: Record<string, string> = {
    Semillas: "#e8f5e9", Agroquímicos: "#fff3e0", Fertilizantes: "#e3f2fd", Combustible: "#fce4ec", Otros: "#f3e5f5",
  };
  const chipCosto = (o?: string) => {
    if (!o) return null;
    const m: Record<string, [string, string]> = {
      factura: ["#e8f5e9", "#2e7d32"], promedio: ["#f0f0f0", "#666"], provisorio: ["#fff8e1", "#f57f17"], sin_precio: ["#ffebee", "#c62828"],
    };
    const [bg, c] = m[o] || ["#eee", "#555"];
    return <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 99, background: bg, color: c, marginLeft: 6 }}>{o.replace("_", " ")}</span>;
  };

  return (
    <div style={{ maxWidth: 1150, margin: "0 auto" }}>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>📦 Stock de insumos</h1>
        <p style={{ margin: "4px 0 0", color: "#888", fontSize: 14 }}>
          Entradas (remitos) y salidas (labores) de cada producto. Tocá un producto para ver sus movimientos, y un movimiento para abrir el remito o la labor.
        </p>
      </div>

      {/* ══════════ FICHA DEL PRODUCTO ══════════ */}
      {sel && insSel && (
        <div style={card}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
            <div>
              <button onClick={() => setSel(null)} style={{ ...btn(false), marginBottom: 8 }}>← Volver al listado</button>
              <div style={{ fontSize: 20, fontWeight: 800 }}>{insSel.nombre}</div>
              <div style={{ fontSize: 12, color: "#888" }}>{insSel.categoria}{insSel.subcategoria ? ` · ${insSel.subcategoria}` : ""} · {insSel.unidad}</div>
            </div>
            <div style={{ display: "flex", gap: 24 }}>
              <div><div style={{ fontSize: 11, color: "#888" }}>ENTRADAS</div><div style={{ fontWeight: 700, fontSize: 18, color: "#2e7d32" }}>{fmt(totEnt)}</div></div>
              <div><div style={{ fontSize: 11, color: "#888" }}>SALIDAS</div><div style={{ fontWeight: 700, fontSize: 18, color: "#c62828" }}>{fmt(totSal)}</div></div>
              <div><div style={{ fontSize: 11, color: "#888" }}>STOCK{fechaCorte ? ` AL ${fmtF(fechaCorte)}` : ""}</div>
                <div style={{ fontWeight: 800, fontSize: 22, color: totEnt - totSal < -0.0001 ? "#c62828" : "#111" }}>{fmt(totEnt - totSal)} <span style={{ fontSize: 13, color: "#888" }}>{insSel.unidad}</span></div></div>
            </div>
          </div>

          {tuvoNegativo && (
            <div style={{ background: "#fff8e1", color: "#8a5a00", padding: "8px 12px", borderRadius: 8, fontSize: 12, marginBottom: 12 }}>
              ⚠️ En algún momento el stock quedó negativo (en rojo): se usó antes de que figure la entrada. Suele ser un remito cargado con fecha posterior a la labor.
            </div>
          )}

          {ficha.length === 0 ? (
            <div style={{ color: "#888", padding: 12 }}>Sin movimientos{fechaCorte ? " hasta esa fecha" : ""}.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>
                <th style={th}>FECHA</th><th style={th}>MOVIMIENTO</th><th style={th}>DETALLE</th>
                <th style={thR}>ENTRADA</th><th style={thR}>SALIDA</th><th style={thR}>SALDO</th><th style={thR}>COSTO U$S</th>
              </tr></thead>
              <tbody>
                {ficha.map((m) => (
                  <tr key={m.id} onClick={() => m.destino && router.push(m.destino)}
                    title={m.destino ? (esEntrada(m) ? "Abrir el remito" : "Abrir la labor") : ""}
                    style={{ cursor: m.destino ? "pointer" : "default" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "#f5f9ff")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "white")}>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtF(m.f)}</td>
                    <td style={{ ...td, fontWeight: 600, color: esEntrada(m) ? "#2e7d32" : "#333" }}>
                      {esEntrada(m) ? "⬇ " : "⬆ "}<span style={{ textDecoration: m.destino ? "underline dotted" : "none" }}>{m.origen}</span>
                    </td>
                    <td style={{ ...td, fontSize: 12, color: "#666" }}>{m.detalle}</td>
                    <td style={{ ...tdR, color: "#2e7d32" }}>{esEntrada(m) ? fmt(m.cantidad) : ""}</td>
                    <td style={{ ...tdR, color: "#c62828" }}>{!esEntrada(m) ? fmt(m.cantidad) : ""}</td>
                    <td style={{ ...tdR, fontWeight: 700, color: m.saldo < -0.0001 ? "#c62828" : "#111" }}>{fmt(m.saldo)}</td>
                    <td style={{ ...tdR, fontSize: 12, color: "#888" }}>{m.costo_unit_usd != null ? fmt(m.costo_unit_usd) : ""}{chipCosto(m.costo_origen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ══════════ LISTADO ══════════ */}
      {!sel && (
        <div style={card}>
          <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
            <input type="text" placeholder="Buscar producto…" value={buscar} onChange={(e) => setBuscar(e.target.value)} style={{ ...input, width: 240 }} autoFocus />
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <label style={{ fontSize: 13, fontWeight: 600, color: "#555" }}>Stock al:</label>
              <input type="date" value={fechaCorte} onChange={(e) => setFechaCorte(e.target.value)} style={input} />
              {fechaCorte && <button onClick={() => setFechaCorte("")} style={btn(false)}>Hoy</button>}
            </div>
            <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
              <button onClick={() => setVer("con_stock")} style={btn(ver === "con_stock")}>Con stock</button>
              <button onClick={() => setVer("todos")} style={btn(ver === "todos")}>Todos</button>
              {negativos > 0 && <button onClick={() => setVer("negativos")} style={{ ...btn(ver === "negativos"), color: ver === "negativos" ? "white" : "#c62828" }}>Negativos ({negativos})</button>}
            </div>
          </div>

          {loading ? (
            <p style={{ color: "#888" }}>Cargando…</p>
          ) : filas.length === 0 ? (
            <p style={{ color: "#999" }}>No hay insumos para mostrar.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>
                <th style={th}>INSUMO</th><th style={th}>CATEGORÍA</th><th style={thR}>ENTRADAS</th><th style={thR}>SALIDAS</th>
                <th style={thR}>STOCK</th><th style={th}>UNIDAD</th><th style={th}></th>
              </tr></thead>
              <tbody>
                {filas.map((i) => (
                  <tr key={i.id} onClick={() => setSel(String(i.id))} style={{ cursor: "pointer" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "#fafafa")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "white")}>
                    <td style={{ ...td, fontWeight: 600 }}>{i.nombre}</td>
                    <td style={td}>
                      <span style={{ background: categoriaColor[i.categoria] || "#eee", padding: "2px 9px", borderRadius: 20, fontSize: 12 }}>{i.subcategoria || i.categoria || "—"}</span>
                    </td>
                    <td style={{ ...tdR, color: "#2e7d32" }}>{fmt(i.ent)}</td>
                    <td style={{ ...tdR, color: "#c62828" }}>{fmt(i.sal)}</td>
                    <td style={{ ...tdR, fontWeight: 800, fontSize: 15, color: i.stock < -0.0001 ? "#c62828" : "#111" }}>{fmt(i.stock)}</td>
                    <td style={{ ...td, color: "#888" }}>{i.unidad}</td>
                    <td style={{ ...td, color: "#1565c0", fontSize: 12, whiteSpace: "nowrap" }}>Ver movimientos →</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
