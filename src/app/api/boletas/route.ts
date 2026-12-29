import { NextResponse } from "next/server";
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

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limitParam = Number(searchParams.get("limit") || "200");
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(500, Math.round(limitParam)))
      : 200;

    const { supabase } = createServerSupabaseClient();

    let credibilidadColumnMissing = false;
    const primary = await supabase
      .from("boletas_envios")
      .select("id, dni, nombre_principal, storage_path, public_url, credibilidad, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);

    let records = primary.data;
    let dbError = primary.error;

    if (dbError && isMissingCredibilidadColumn(dbError)) {
      credibilidadColumnMissing = true;
      const fallback = await supabase
        .from("boletas_envios")
        .select("id, dni, nombre_principal, storage_path, public_url, created_at")
        .order("created_at", { ascending: false })
        .limit(limit);

      records = (fallback.data ?? []).map((row) => ({ ...row, credibilidad: null }));
      dbError = fallback.error;
    }

    if (dbError) {
      return NextResponse.json(
        { error: `Error al listar boletas: ${dbError.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        records: records ?? [],
        credibilidad_column_missing: credibilidadColumnMissing,
      },
      { status: 200 }
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Error inesperado al consultar boletas.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
