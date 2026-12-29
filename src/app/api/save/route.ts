import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import {
  buildStoragePath,
  cleanDni,
  getDateFolder,
  getExtensionFromMime,
  isValidDni,
  normalizeNombreDisplay,
} from "@/lib/sanitize";
import { createServerSupabaseClient } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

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

function parseCredibilidad(raw: FormDataEntryValue | null): number | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function isMissingCredibilidadColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message || "").toLowerCase();
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    (msg.includes("credibilidad") && (msg.includes("column") || msg.includes("schema cache")))
  );
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("image");
    const rawDni = formData.get("dni");
    const rawNombre = formData.get("nombre_principal");
    const credibilidad = parseCredibilidad(formData.get("credibilidad"));

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "No se recibió la foto de la boleta." },
        { status: 400 }
      );
    }

    const mimeType = file.type || "image/jpeg";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return NextResponse.json(
        { error: "Formato de imagen no válido. Usa JPG, PNG o WebP." },
        { status: 400 }
      );
    }

    if (file.size === 0 || file.size > MAX_BYTES) {
      return NextResponse.json(
        { error: "La imagen debe pesar máximo 10 MB." },
        { status: 400 }
      );
    }

    const dni = cleanDni(typeof rawDni === "string" ? rawDni : "");
    if (!isValidDni(dni)) {
      return NextResponse.json(
        { error: "El DNI del destinatario es obligatorio y debe tener exactamente 8 dígitos." },
        { status: 400 }
      );
    }

    const nombreNormalized = normalizeNombreDisplay(
      typeof rawNombre === "string" ? rawNombre : ""
    );
    const nombrePrincipal = nombreNormalized || null;

    const { supabase, bucket, useDateFolder } = createServerSupabaseClient();
    const ext = getExtensionFromMime(mimeType);
    const dateFolder = getDateFolder();
    const fileBuffer = Buffer.from(await file.arrayBuffer());

    let uploadedPath: string | null = null;
    let lastUploadError: string | null = null;

    // Intenta guardar sin sobrescribir; si hay colisión, añade un sufijo corto.
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = attempt === 0 ? undefined : generateShortSuffix();
      const candidatePath = buildStoragePath({
        dni,
        nombrePrincipal,
        ext,
        useDateFolder,
        dateFolder,
        suffix,
      });

      const { error: uploadError } = await supabase.storage
        .from(bucket)
        .upload(candidatePath, fileBuffer, {
          contentType: mimeType,
          upsert: false,
          cacheControl: "3600",
        });

      if (!uploadError) {
        uploadedPath = candidatePath;
        break;
      }

      if (isDuplicateStorageError(uploadError)) {
        lastUploadError = uploadError.message;
        continue;
      }

      return NextResponse.json(
        { error: `Error al subir la imagen a Supabase Storage: ${uploadError.message}` },
        { status: 500 }
      );
    }

    if (!uploadedPath) {
      return NextResponse.json(
        {
          error: `No se pudo generar un nombre único en Storage. Último error: ${
            lastUploadError || "colisión repetida"
          }`,
        },
        { status: 409 }
      );
    }

    const { data: publicUrlData } = supabase.storage
      .from(bucket)
      .getPublicUrl(uploadedPath);
    const publicUrl = publicUrlData?.publicUrl ?? null;

    let credibilidadColumnMissing = false;
    let { data: insertedRow, error: dbError } = await supabase
      .from("boletas_envios")
      .insert({
        dni,
        nombre_principal: nombrePrincipal,
        storage_path: uploadedPath,
        public_url: publicUrl,
        ...(credibilidad !== null ? { credibilidad } : {}),
      })
      .select("id, dni, nombre_principal, storage_path, public_url, credibilidad, created_at")
      .single();

    // Compatibilidad retroactiva si aún no se ejecutó el ALTER TABLE para `credibilidad`
    if (dbError && isMissingCredibilidadColumn(dbError)) {
      credibilidadColumnMissing = true;
      const fallback = await supabase
        .from("boletas_envios")
        .insert({
          dni,
          nombre_principal: nombrePrincipal,
          storage_path: uploadedPath,
          public_url: publicUrl,
        })
        .select("id, dni, nombre_principal, storage_path, public_url, created_at")
        .single();

      insertedRow = fallback.data
        ? { ...fallback.data, credibilidad }
        : null;
      dbError = fallback.error;
    }

    if (dbError) {
      // Limpia el archivo huérfano si falló el registro en base de datos
      await supabase.storage.from(bucket).remove([uploadedPath]);
      return NextResponse.json(
        { error: `Error al guardar en boletas_envios: ${dbError.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        record: insertedRow,
        storage_path: uploadedPath,
        public_url: publicUrl,
        credibilidad_column_missing: credibilidadColumnMissing,
      },
      { status: 201 }
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Error inesperado al guardar en Supabase.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
