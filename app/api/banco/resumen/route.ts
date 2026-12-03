// Recibe el PDF del resumen de cuenta y devuelve los movimientos leídos.
// No guarda nada: la comparación con el sistema se hace en la pantalla.
import { extraerLineas, parsearResumen } from "@/lib/resumenBanco";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const archivo = form.get("pdf");
    if (!archivo || typeof archivo === "string") {
      return Response.json({ error: "Falta el PDF del resumen" }, { status: 400 });
    }
    const buf = new Uint8Array(await archivo.arrayBuffer());
    const lineas = await extraerLineas(buf);
    return Response.json(parsearResumen(lineas));
  } catch (e: any) {
    return Response.json({ error: "No se pudo leer el PDF: " + (e?.message || e) }, { status: 500 });
  }
}
