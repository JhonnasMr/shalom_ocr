/**
 * Helpers para limpiar, validar y construir nombres de archivo para Supabase Storage.
 */

export function cleanDni(raw: string | null | undefined): string {
  if (!raw) return "";
  const digits = raw.replace(/\D/g, "");
  return digits.slice(0, 8);
}

export function isValidDni(dni: string): boolean {
  return /^\d{8}$/.test(dni);
}

/**
 * Normaliza el nombre principal:
 * - Elimina tildes y diacríticos
 * - Convierte a MAYÚSCULAS
 * - Reemplaza caracteres raros por espacios y colapsa espacios repetidos
 */
export function normalizeNombreDisplay(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Convierte el nombre normalizado en una parte segura para el nombre de archivo.
 * Si está vacío, devuelve "SIN_NOMBRE".
 */
export function sanitizeNombreForFilename(raw: string | null | undefined): string {
  const normalized = normalizeNombreDisplay(raw);
  if (!normalized) return "SIN_NOMBRE";
  const slug = normalized.replace(/\s+/g, "_").replace(/^_+|_+$/g, "");
  return slug.slice(0, 80) || "SIN_NOMBRE";
}

export function getExtensionFromMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/jpeg":
    case "image/jpg":
    default:
      return "jpg";
  }
}

/**
 * Fecha en formato YYYY-MM-DD (zona horaria America/Lima por defecto).
 */
export function getDateFolder(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function buildBaseFilename(
  dni: string,
  nombrePrincipal: string | null | undefined,
  suffix?: string
): string {
  const safeDni = cleanDni(dni);
  const safeName = sanitizeNombreForFilename(nombrePrincipal);
  return suffix ? `${safeDni}_${safeName}_${suffix}` : `${safeDni}_${safeName}`;
}

export function buildStoragePath(params: {
  dni: string;
  nombrePrincipal?: string | null;
  ext: string;
  useDateFolder?: boolean;
  dateFolder?: string;
  suffix?: string;
}): string {
  const { dni, nombrePrincipal, ext, useDateFolder = true, dateFolder, suffix } = params;
  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "jpg";
  const baseName = buildBaseFilename(dni, nombrePrincipal, suffix);
  const fileName = `${baseName}.${cleanExt}`;
  if (!useDateFolder) return fileName;
  const folder = dateFolder || getDateFolder();
  return `${folder}/${fileName}`;
}
