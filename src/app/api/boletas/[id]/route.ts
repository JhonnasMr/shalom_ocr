import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import {
  buildStoragePath,
  cleanDni,
  isValidDni,
  normalizeNombreDisplay,
} from "@/lib/sanitize";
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

function isDuplicateStorageError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { message?: string; status?: number | string; statusCode?: number | string };
  const msg = (e.message || "").toLowerCase();
  return (
    String(e.statusCode) === "409" ||
    String(e.status) === "409" ||
    msg.includes("already exists") ||
    msg.includes("duplicate")
  );
}

function generateShortSuffix(): string {
  return randomBytes(2).toString("hex").toUpperCase();
}

function parseStorageLocation(storagePath: string): { folder: string; ext: string } {
  const slashIndex = storagePath.lastIndexOf("/");
  const folder = slashIndex >= 0 ? storagePath.slice(0, slashIndex) : "";
  const fileName = slashIndex >= 0 ? storagePath.slice(slashIndex + 1) : storagePath;
  const dotIndex = fileName.lastIndexOf(".");
  const ext =
    dotIndex >= 0 && dotIndex < fileName.length - 1
      ? fileName.slice(dotIndex + 1).toLowerCase()
      : "jpg";
  return { folder, ext };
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

    const { supabase, bucket } = createServerSupabaseClient();

    // 1. Obtener registro actual para conocer el storage_path vigente
    const { data: existing, error: fetchError } = await supabase
      .from("boletas_envios")
      .select("id, dni, nombre_principal, storage_path, public_url")
      .eq("id", id)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: `Error al buscar la boleta: ${fetchError.message}` },
        { status: 500 }
      );
    }

    if (!existing) {
      return NextResponse.json(
        { error: "No se encontró la boleta solicitada." },
        { status: 404 }
      );
    }

    // 2. Calcular nueva ruta conservando carpeta (fecha) y extensión originales
    const oldPath = existing.storage_path;
    const { folder, ext } = parseStorageLocation(oldPath);
    const baseCandidatePath = buildStoragePath({
      dni,
      nombrePrincipal,
      ext,
      useDateFolder: Boolean(folder),
      dateFolder: folder || undefined,
    });

    let newPath = oldPath;
    let newPublicUrl = existing.public_url;
    let movedInStorage = false;

    if (oldPath && baseCandidatePath !== oldPath) {
      let lastMoveError: string | null = null;

      for (let attempt = 0; attempt < 5; attempt++) {
        const suffix = attempt === 0 ? undefined : generateShortSuffix();
        const candidatePath = buildStoragePath({
          dni,
          nombrePrincipal,
          ext,
          useDateFolder: Boolean(folder),
          dateFolder: folder || undefined,
          suffix,
        });

        const { error: moveError } = await supabase.storage
          .from(bucket)
          .move(oldPath, candidatePath);

        if (!moveError) {
          newPath = candidatePath;
          movedInStorage = true;
          const { data: publicUrlData } = supabase.storage
            .from(bucket)
            .getPublicUrl(newPath);
          newPublicUrl = publicUrlData?.publicUrl ?? existing.public_url;
          break;
        }

        if (isDuplicateStorageError(moveError)) {
          lastMoveError = moveError.message;
          continue;
        }

        return NextResponse.json(
          {
            error: `No se pudo renombrar la imagen en Storage: ${moveError.message}. Si usas SUPABASE_ANON_KEY, ejecuta las políticas UPDATE/DELETE de storage.objects en supabase/schema.sql.`,
          },
          { status: 500 }
        );
      }

      if (!movedInStorage) {
        return NextResponse.json(
          {
            error: `No se pudo generar un nombre único en Storage al renombrar. Último error: ${
              lastMoveError || "colisión repetida"
            }`,
          },
          { status: 409 }
        );
      }
    }

    // 3. Actualizar registro en boletas_envios (con rollback en Storage si falla)
    let credibilidadColumnMissing = false;
    const primary = await supabase
      .from("boletas_envios")
      .update({
        dni,
        nombre_principal: nombrePrincipal,
        storage_path: newPath,
        public_url: newPublicUrl,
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
          storage_path: newPath,
          public_url: newPublicUrl,
        })
        .eq("id", id)
        .select("id, dni, nombre_principal, storage_path, public_url, created_at")
        .maybeSingle();

      updated = fallback.data ? { ...fallback.data, credibilidad: null } : null;
      dbError = fallback.error;
    }

    if (dbError || !updated) {
      // Revertir el renombre en Storage para mantener DB y Storage sincronizados
      if (movedInStorage) {
        await supabase.storage.from(bucket).move(newPath, oldPath);
      }

      if (dbError) {
        return NextResponse.json(
          {
            error: `Error al actualizar boleta: ${dbError.message}. Si usas SUPABASE_ANON_KEY, ejecuta la política UPDATE de supabase/schema.sql.`,
          },
          { status: 500 }
        );
      }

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
        renamed: movedInStorage,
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
