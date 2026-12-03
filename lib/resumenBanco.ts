// ════════════════════════════════════════════════════════════════════════════
// Lectura del resumen de cuenta del banco (PDF del Santander).
// 1) extraerLineas: arma las líneas del PDF a partir de la posición de cada
//    texto (como se ven en pantalla).
// 2) parsearResumen: saca período, saldos y movimientos en pesos. Si cada
//    movimiento es débito o crédito se decide con el saldo (saldo anterior ±
//    importe = saldo nuevo), así no depende de las columnas.
// ════════════════════════════════════════════════════════════════════════════

export type MovBanco = {
  fecha: string;            // YYYY-MM-DD
  comprobante: string;
  descripcion: string;
  detalle: string;          // segunda línea: "A agrosur sa / - var / 30657159618"
  contraparte: string;      // "agrosur sa"
  cuit: string;             // "30657159618"
  debito: number;
  credito: number;
  saldo: number;
  tipo: "transferencia_enviada" | "transferencia_recibida" | "imp_25413" | "comision" | "iva" |
        "percepcion_iva" | "iibb" | "sellos" | "otro_debito" | "otro_credito";
};
export type Resumen = {
  banco: string; cuenta: string; desde: string; hasta: string;
  saldoInicial: number; saldoFinal: number; movimientos: MovBanco[]; avisos: string[];
};

const aNum = (s: string) => Number(s.replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", "."));
const aFecha = (d: string) => { const [dd, mm, yy] = d.split("/"); return `${yy.length === 2 ? "20" + yy : yy}-${mm}-${dd}`; };
const PESOS = /\$\s?-?[\d.]+,\d{2}/g;

export async function extraerLineas(data: Uint8Array): Promise<string[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(data);
  const lineas: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const filas = new Map<number, { x: number; s: string; w: number }[]>();
    for (const it of tc.items as any[]) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 2) * 2; // tolerancia de 2 pt
      const x = it.transform[4];
      const arr = filas.get(y) || [];
      arr.push({ x, s: it.str, w: it.width || 0 });
      filas.set(y, arr);
    }
    const ys = [...filas.keys()].sort((a, b) => b - a);
    for (const y of ys) {
      const items = filas.get(y)!.sort((a, b) => a.x - b.x);
      let linea = "", fin = -1;
      for (const it of items) {
        if (linea && it.x - fin > 3) linea += "   ";
        else if (linea && !linea.endsWith(" ") && !it.s.startsWith(" ")) linea += it.x - fin > 0.5 ? " " : "";
        linea += it.s;
        fin = it.x + it.w;
      }
      lineas.push(linea.replace(/\s+$/, ""));
    }
  }
  return lineas;
}

const clasificar = (desc: string, esDebito: boolean): MovBanco["tipo"] => {
  const d = desc.toLowerCase();
  if (/25\.?413/.test(d)) return "imp_25413";
  if (/percep.*iva|rg\s*2408|iva\s*percep/.test(d)) return "percepcion_iva";
  if (/\biva\b/.test(d)) return "iva";
  if (/sircreb|ingresos brutos|iibb|ret\.?\s*ib/.test(d)) return "iibb";
  if (/sellos/.test(d)) return "sellos";
  if (/comision|comisión|mantenimiento|cargo|gasto/.test(d)) return "comision";
  if (/transf|debito transf|deb\.? transf/.test(d)) return esDebito ? "transferencia_enviada" : "transferencia_recibida";
  return esDebito ? "otro_debito" : "otro_credito";
};

export function parsearResumen(lineas: string[]): Resumen {
  const r: Resumen = { banco: "", cuenta: "", desde: "", hasta: "", saldoInicial: 0, saldoFinal: 0, movimientos: [], avisos: [] };
  const texto = lineas.join("\n");
  if (/santander/i.test(texto)) r.banco = "Santander";
  const d = texto.match(/Desde:\s*(\d{2}\/\d{2}\/\d{2,4})/); if (d) r.desde = aFecha(d[1]);
  const h = texto.match(/Hasta:\s*(\d{2}\/\d{2}\/\d{2,4})/); if (h) r.hasta = aFecha(h[1]);
  const c = texto.match(/Cuenta Corriente N[ºo°]\s*([\d\-\/]+)/i); if (c) r.cuenta = c[1];

  let enPesos = false, saldo: number | null = null, ultimo: MovBanco | null = null;
  for (const raw of lineas) {
    const l = raw.trim();
    if (/^Movimientos en pesos/i.test(l)) { enPesos = true; continue; }
    if (/^Movimientos en d[oó]lares|^Detalle impositivo/i.test(l)) { enPesos = false; ultimo = null; continue; }
    if (!enPesos) continue;
    const montos = l.match(PESOS) || [];
    if (/Saldo Inicial/i.test(l) && montos.length) { saldo = aNum(montos[montos.length - 1]); r.saldoInicial = saldo; ultimo = null; continue; }
    if (/Saldo total/i.test(l) && montos.length) { r.saldoFinal = aNum(montos[montos.length - 1]); ultimo = null; continue; }
    const mf = l.match(/^(\d{2}\/\d{2}\/\d{2,4})\s+(.*)$/);
    if (mf && montos.length >= 2) {
      const importe = aNum(montos[montos.length - 2]);
      const nuevo = aNum(montos[montos.length - 1]);
      let resto = mf[2].slice(0, mf[2].indexOf(montos[0] as string)).trim();
      let comp = "";
      const mc = resto.match(/^(\d{3,})\s+(.*)$/); if (mc) { comp = mc[1]; resto = mc[2]; }
      // a veces el comprobante viene después de la descripción en otra columna
      const mc2 = !comp && resto.match(/^(.*?)\s{2,}(\d{3,})$/); if (mc2) { resto = mc2[1]; comp = mc2[2]; }
      let esDebito: boolean;
      if (saldo != null && Math.abs(saldo - importe - nuevo) < 0.02) esDebito = true;
      else if (saldo != null && Math.abs(saldo + importe - nuevo) < 0.02) esDebito = false;
      else { esDebito = nuevo < (saldo ?? nuevo); r.avisos.push(`No cierra el saldo en ${mf[1]} ${resto} (${importe})`); }
      const m: MovBanco = {
        fecha: aFecha(mf[1]), comprobante: comp, descripcion: resto.replace(/\s+/g, " "), detalle: "", contraparte: "", cuit: "",
        debito: esDebito ? importe : 0, credito: esDebito ? 0 : importe, saldo: nuevo,
        tipo: clasificar(resto, esDebito),
      };
      r.movimientos.push(m);
      saldo = nuevo; ultimo = m;
      continue;
    }
    // segunda línea del movimiento (contraparte / CUIT)
    if (ultimo && !montos.length && l && !/^Fecha\s|Comprobante|Movimiento|Salvo error|Cuenta Corriente N|^Saldo total|^\d+\s*-\s*\d+$/i.test(l)) {
      if (!ultimo.detalle) {
        ultimo.detalle = l.replace(/\s+/g, " ");
        const cu = l.match(/(\d{11})\b/); if (cu) ultimo.cuit = cu[1];
        const cp = l.match(/^(?:A|De)\s+(.+?)\s*\//i); if (cp) ultimo.contraparte = cp[1].trim();
      }
    }
  }
  if (!r.saldoFinal && r.movimientos.length) r.saldoFinal = r.movimientos[r.movimientos.length - 1].saldo;
  if (!r.movimientos.length) r.avisos.push("No encontré movimientos en pesos: ¿es un resumen del Santander en PDF?");
  const calc = r.saldoInicial + r.movimientos.reduce((a, m) => a + m.credito - m.debito, 0);
  if (r.saldoFinal && Math.abs(calc - r.saldoFinal) > 0.02) r.avisos.push(`Los movimientos no cierran con el saldo final (${calc.toFixed(2)} vs ${r.saldoFinal.toFixed(2)}).`);
  return r;
}
