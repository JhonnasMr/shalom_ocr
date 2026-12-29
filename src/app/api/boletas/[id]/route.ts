import { NextResponse } from "next/server";
import { cleanDni, isValidDni, normalizeNombreDisplay } from "@/lib/sanitize";
import { createServerSupabaseClient } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isMissingCredibilidadColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message || "").toLowerCase();
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    (msg.includes("credibilidad") && (msg.includes("column") || msg.includes("schema cache")))
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!id || id.length < 10) {
      return NextResponse.json({ error: "ID de boleta inválido." }, { status: 400 });
    }

    const body = (await request.json()) as {
      dni?: string;
      nombre_principal?: string | null;
      credibilidad?: number | null;
    };

    const dni = cleanDni(typeof body.dni === "string" ? body.dni : "");
    if (!isValidDni(dni)) {
      return NextResponse.json(
        { error: "El DNI debe tener exactamente 8 dígitos numéricos." },
        { status: 400 }
      );
    }

    const normalizedNombre = normalizeNombreDisplay(
      typeof body.nombre_principal === "string" ? body.nombre_principal : ""
    );
    const nombrePrincipal = normalizedNombre || null;

    const credibilidad =
      typeof body.credibilidad === "number" && Number.isFinite(body.credibilidad)
        ? Math.max(0, Math.min(100, Math.round(body.credibilidad)))
        : 100;

    const { supabase } = createServerSupabaseClient();

    let credibilidadColumnMissing = false;
    const primary = await supabase
      .from("boletas_envios")
      .update({
        dni,
        nombre_principal: nombrePrincipal,
        credibilidad,
      })
      .eq("id", id)
      .select("id, dni, nombre_principal, storage_path, public_url, credibilidad, created_at")
      .maybeSingle();

    let updated = primary.data;
    let dbError = primary.error;

    if (dbError && isMissingCredibilidadColumn(dbError)) {
      credibilidadColumnMissing = true;
      const fallback = await supabase
        .from("boletas_envios")
        .update({
          dni,
          nombre_principal: nombrePrincipal,
        })
        .eq("id", id)
        .select("id, dni, nombre_principal, storage_path, public_url, created_at")
        .maybeSingle();

      updated = fallback.data ? { ...fallback.data, credibilidad: null } : null;
      dbError = fallback.error;
    }

    if (dbError) {
      return NextResponse.json(
        {
          error: `Error al actualizar boleta: ${dbError.message}. Si usas SUPABASE_ANON_KEY, ejecuta la política UPDATE de supabase/schema.sql.`,
        },
        { status: 500 }
      );
    }

    if (!updated) {
      return NextResponse.json(
        {
          error:
            "No se encontró la boleta o no hay permiso UPDATE en Supabase. Revisa las políticas RLS en supabase/schema.sql.",
        },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        record: updated,
        credibilidad_column_missing: credibilidadColumnMissing,
      },
      { status: 200 }
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Error inesperado al actualizar la boleta.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
