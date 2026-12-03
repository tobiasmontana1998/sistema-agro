"use client";

// ════════════════════════════════════════════════════════════════════════════
// EDITAR REMITO
// ----------------------------------------------------------------------------
// • Guarda fecha, N° y proveedor en las líneas Y en la cabecera del remito.
// • Las líneas que se quitan con ✕ se borran de verdad del stock.
// • La factura: solo se toca si la cambiás. Si cada línea está vinculada a su
//   propia factura (vinculación por línea desde Cargar Gasto), se respeta.
// • Si algo falla, lo dice (antes mostraba ✅ igual).
// ════════════════════════════════════════════════════════════════════════════

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

const MIXTA = "__mixta__"; // las líneas tienen facturas distintas

type Linea = { id: string; insumo_id: string; cantidad: string; factura_id: string | null };

export default function EditarRemito() {
  const { id } = useParams();
  const router = useRouter();
  const numeroOriginal = decodeURIComponent(id as string);

  const [fecha, setFecha] = useState("");
  const [proveedorId, setProveedorId] = useState("");
  const [nroRemito, setNroRemito] = useState("");
  const [facturaId, setFacturaId] = useState("");
  const [facturaInicial, setFacturaInicial] = useState("");
  const [facturas, setFacturas] = useState<any[]>([]);
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [borradas, setBorradas] = useState<string[]>([]);
  const [remitoIds, setRemitoIds] = useState<string[]>([]);
  const [proveedores, setProveedores] = useState<any[]>([]);
  const [insumos, setInsumos] = useState<any[]>([]);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [noEncontrado, setNoEncontrado] = useState(false);

  useEffect(() => {
    const fetchData = async () => {
      const [{ data: provs }, { data: ins }, { data: movs }, { data: rems }] = await Promise.all([
        supabase.from("proveedores").select("id, razon_social").order("razon_social"),
        supabase.from("insumos").select("id, nombre, unidad").order("nombre"),
        supabase.from("stock_movimientos").select("*").eq("numero_remito", numeroOriginal).eq("tipo", "entrada").order("id"),
        supabase.from("remitos").select("id, factura_id, fecha, proveedor_id").eq("numero_remito", numeroOriginal),
      ]);
      setProveedores(provs || []);
      setInsumos(ins || []);
      const remito = (rems || [])[0];
      if (!movs || movs.length === 0) { setNoEncontrado(true); setCargando(false); return; }

      setFecha(movs[0].fecha || remito?.fecha || "");
      setProveedorId(String(movs[0].proveedor_id || remito?.proveedor_id || ""));
      setNroRemito(movs[0].numero_remito || "");
      setRemitoIds([...new Set([...(rems || []).map((r: any) => String(r.id)), ...movs.map((m: any) => m.remito_id).filter(Boolean).map(String)])]);

      // Factura de cada línea: la propia, o la del remito entero
      const ls: Linea[] = movs.map((m: any) => ({
        id: String(m.id), insumo_id: String(m.insumo_id), cantidad: m.cantidad?.toString() || "",
        factura_id: m.factura_id ? String(m.factura_id) : (remito?.factura_id ? String(remito.factura_id) : null),
      }));
      setLineas(ls);
      const distintas = [...new Set(ls.map((l) => l.factura_id || ""))];
      const inicial = distintas.length === 1 ? distintas[0] : MIXTA;
      setFacturaId(inicial);
      setFacturaInicial(inicial);
      setCargando(false);
    };
    fetchData();
  }, [numeroOriginal]);

  // Facturas del proveedor elegido (como en los ERP), más las ya vinculadas
  useEffect(() => {
    const cargarFacturas = async () => {
      let q = supabase.from("facturas")
        .select("id, Numero_factura, Fecha, proveedor_id, tipo_comprobante, factura_items(insumo_id, insumos(nombre))")
        .eq("Tipo", "Insumos").order("Fecha", { ascending: false }).limit(1000);
      if (proveedorId) q = q.eq("proveedor_id", proveedorId);
      const { data } = await q;
      const lista: any[] = (data || []).filter((f: any) => !(f.tipo_comprobante || "").startsWith("Nota de"));
      const vinculadas = [...new Set(lineas.map((l) => l.factura_id).filter(Boolean))] as string[];
      const faltan = vinculadas.filter((v) => !lista.some((f: any) => String(f.id) === v));
      if (faltan.length > 0) {
        const { data: extra } = await supabase.from("facturas").select("id, Numero_factura, Fecha, proveedor_id, factura_items(insumo_id, insumos(nombre))").in("id", faltan);
        lista.push(...(extra || []));
      }
      setFacturas(lista);
    };
    if (!cargando) cargarFacturas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proveedorId, cargando]);

  const nombreFactura = (fid: string | null) => {
    if (!fid) return "";
    const f = facturas.find((x) => String(x.id) === String(fid));
    return f ? f.Numero_factura : "factura";
  };

  const agregarLinea = () => setLineas([...lineas, { id: "", insumo_id: "", cantidad: "", factura_id: facturaId && facturaId !== MIXTA ? facturaId : null }]);
  const quitarLinea = (index: number) => {
    const l = lineas[index];
    if (l.id) {
      const nombre = insumos.find((i) => String(i.id) === l.insumo_id)?.nombre || "esta línea";
      if (!confirm(`¿Quitar ${nombre} (${l.cantidad}) del remito? Se borra del stock al guardar.`)) return;
      setBorradas([...borradas, l.id]);
    }
    setLineas(lineas.filter((_, i) => i !== index));
  };
  const actualizarLinea = (index: number, campo: "insumo_id" | "cantidad", valor: string) => {
    const updated = [...lineas];
    updated[index] = { ...updated[index], [campo]: valor };
    setLineas(updated);
  };

  const guardarEdicion = async () => {
    if (!fecha) { alert("Ingresá la fecha"); return; }
    if (!nroRemito.trim()) { alert("Ingresá el N° de remito"); return; }
    if (lineas.length === 0) { alert("El remito no tiene insumos. Si querés borrarlo entero, hacelo desde el Historial."); return; }
    if (lineas.some((l) => !l.insumo_id || !l.cantidad)) { alert("Completá todos los insumos"); return; }

    setGuardando(true);
    const errores: string[] = [];
    const cambioFactura = facturaId !== facturaInicial && facturaId !== MIXTA;
    const facturaDe = (l: Linea) => (cambioFactura ? (facturaId || null) : l.factura_id);
    const remitoId = remitoIds[0] || null;

    // 1. Líneas quitadas
    if (borradas.length > 0) {
      const { error } = await supabase.from("stock_movimientos").delete().in("id", borradas);
      if (error) errores.push("Borrar líneas: " + error.message);
    }

    // 2. Líneas existentes
    for (const l of lineas.filter((x) => x.id)) {
      const { error } = await supabase.from("stock_movimientos").update({
        fecha, proveedor_id: proveedorId || null, numero_remito: nroRemito.trim(),
        insumo_id: l.insumo_id, cantidad: Number(l.cantidad), factura_id: facturaDe(l),
      }).eq("id", l.id);
      if (error) errores.push(`Línea ${insumos.find((i) => String(i.id) === l.insumo_id)?.nombre || ""}: ${error.message}`);
    }

    // 3. Líneas nuevas
    const nuevas = lineas.filter((x) => !x.id).map((l) => ({
      insumo_id: l.insumo_id, tipo: "entrada", cantidad: Number(l.cantidad), motivo: "remito",
      fecha, proveedor_id: proveedorId || null, numero_remito: nroRemito.trim(),
      remito_id: remitoId, factura_id: facturaDe(l),
    }));
    if (nuevas.length > 0) {
      const { error } = await supabase.from("stock_movimientos").insert(nuevas);
      if (error) errores.push("Líneas nuevas: " + error.message);
    }

    // 4. Cabecera del remito (fecha, N°, proveedor y, si se cambió, la factura)
    const cab: any = { fecha, proveedor_id: proveedorId || null, numero_remito: nroRemito.trim() };
    if (cambioFactura) cab.factura_id = facturaId || null;
    const qCab = remitoIds.length > 0
      ? supabase.from("remitos").update(cab).in("id", remitoIds)
      : supabase.from("remitos").update(cab).eq("numero_remito", numeroOriginal);
    const { error: eCab } = await qCab;
    if (eCab) errores.push("Cabecera del remito: " + eCab.message);

    setGuardando(false);
    if (errores.length > 0) {
      alert("⚠️ No se guardó todo:\n\n" + errores.join("\n"));
      return;
    }
    alert("Remito actualizado ✅");
    router.back();
  };

  const input: React.CSSProperties = { width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #e0e0e0", marginTop: 6, fontSize: 14, boxSizing: "border-box" };
  const lbl: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: "#555", letterSpacing: 0.3 };

  if (cargando) return <div style={{ padding: 40, textAlign: "center", color: "#888" }}>Cargando...</div>;
  if (noEncontrado) return (
    <div style={{ padding: 40, textAlign: "center", color: "#888" }}>
      No encontré líneas para el remito <strong>{numeroOriginal}</strong>.
      <div style={{ marginTop: 12 }}><button onClick={() => router.back()} style={{ padding: "8px 16px", borderRadius: 8, border: "1px solid #ddd", background: "white", cursor: "pointer" }}>Volver</button></div>
    </div>
  );

  const mixta = facturaId === MIXTA;

  return (
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <div style={{ marginBottom: 24 }}>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>✏️ Editar Remito</h1>
        <p style={{ margin: "4px 0 0", color: "#888", fontSize: 14 }}>Modificá los datos del remito. Al guardar, el stock y los costos se recalculan solos.</p>
      </div>

      <div style={{ background: "white", borderRadius: 12, boxShadow: "0 1px 4px rgba(0,0,0,0.06)", padding: 30 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 20, marginBottom: 20 }}>
          <div>
            <div style={lbl}>N° REMITO *</div>
            <input value={nroRemito} onChange={(e) => setNroRemito(e.target.value)} style={input} />
          </div>
          <div>
            <div style={lbl}>FECHA *</div>
            <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} style={input} />
          </div>
          <div>
            <div style={lbl}>PROVEEDOR</div>
            <select value={proveedorId} onChange={(e) => setProveedorId(e.target.value)} style={input}>
              <option value="">Sin proveedor</option>
              {proveedores.map((p) => <option key={p.id} value={p.id}>{p.razon_social}</option>)}
            </select>
          </div>
        </div>

        <div style={{ marginBottom: 24 }}>
          <div style={lbl}>FACTURA VINCULADA</div>
          <select value={facturaId} onChange={(e) => setFacturaId(e.target.value)} style={input}>
            {mixta && <option value={MIXTA}>— Cada línea tiene su factura (no cambiar) —</option>}
            <option value="">Sin vincular</option>
            {facturas.map((f) => (
              <option key={f.id} value={String(f.id)}>
                {f.Numero_factura} — {(f.factura_items || []).map((i: any) => i.insumos?.nombre).filter(Boolean).join(", ")} ({f.Fecha})
              </option>
            ))}
          </select>
          <div style={{ fontSize: 11, color: "#888", marginTop: 4 }}>
            {proveedorId ? "Se muestran las facturas de insumos de este proveedor." : "Elegí el proveedor para ver solo sus facturas."}
            {facturaId !== facturaInicial && " Al guardar, todas las líneas quedan vinculadas a esta factura."}
          </div>
        </div>

        <div style={{ borderTop: "1px solid #f0f0f0", paddingTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>Insumos</div>
            <button onClick={agregarLinea} style={{ padding: "7px 14px", background: "#f5f5f5", border: "1px solid #e0e0e0", borderRadius: 8, cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
              + Agregar insumo
            </button>
          </div>

          {lineas.map((linea, index) => (
            <div key={linea.id || `n${index}`} style={{ display: "grid", gridTemplateColumns: "1fr 160px auto", gap: 12, marginBottom: 12, alignItems: "end" }}>
              <div>
                <div style={{ ...lbl, marginBottom: 4 }}>INSUMO</div>
                <select value={linea.insumo_id} onChange={(e) => actualizarLinea(index, "insumo_id", e.target.value)} style={input}>
                  <option value="">Seleccionar</option>
                  {insumos.map((i) => <option key={i.id} value={String(i.id)}>{i.nombre} ({i.unidad})</option>)}
                </select>
                {mixta && (
                  <div style={{ fontSize: 11, color: linea.factura_id ? "#2e7d32" : "#c62828", marginTop: 4 }}>
                    {linea.factura_id ? `Factura ${nombreFactura(linea.factura_id)}` : "Sin factura"}
                  </div>
                )}
              </div>
              <div>
                <div style={{ ...lbl, marginBottom: 4 }}>CANTIDAD</div>
                <input type="number" value={linea.cantidad} onChange={(e) => actualizarLinea(index, "cantidad", e.target.value)} style={input} />
              </div>
              <button onClick={() => quitarLinea(index)} style={{ padding: "10px 14px", background: "#fee", border: "1px solid #fcc", borderRadius: 8, cursor: "pointer", color: "red", marginBottom: mixta ? 18 : 0 }}>✕</button>
            </div>
          ))}
          {borradas.length > 0 && (
            <div style={{ fontSize: 12, color: "#c62828", marginTop: 4 }}>
              {borradas.length} línea{borradas.length > 1 ? "s" : ""} se va{borradas.length > 1 ? "n" : ""} a borrar al guardar.
            </div>
          )}
        </div>

        <div style={{ marginTop: 24, display: "flex", gap: 12 }}>
          <button onClick={guardarEdicion} disabled={guardando} style={{ padding: "12px 24px", background: "#0f1f17", color: "white", border: "none", borderRadius: 8, cursor: "pointer", fontWeight: 600, fontSize: 14, opacity: guardando ? 0.6 : 1 }}>
            {guardando ? "Guardando…" : "💾 Guardar cambios"}
          </button>
          <button onClick={() => router.back()} style={{ padding: "12px 24px", background: "#f5f5f5", border: "none", borderRadius: 8, cursor: "pointer", fontSize: 14 }}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
