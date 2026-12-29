export interface BoletaRecord {
  id: string;
  dni: string;
  nombre_principal: string | null;
  storage_path: string;
  public_url: string | null;
  credibilidad?: number | null;
  created_at: string;
}

export interface OcrPayload {
  dni?: string;
  nombre_principal?: string;
  box?: [number, number, number, number] | null;
  credibilidad?: number | null;
  elapsed_ms?: number;
  error?: string;
}

export function getCredibilidadMeta(score: number | null | undefined): {
  label: string;
  className: string;
  level: "high" | "medium" | "low" | "unknown";
} {
  if (typeof score !== "number" || !Number.isFinite(score)) {
    return {
      label: "Sin dato",
      className: "bg-slate-100 text-slate-600 border-slate-200",
      level: "unknown",
    };
  }
  const rounded = Math.max(0, Math.min(100, Math.round(score)));
  if (rounded >= 90) {
    return {
      label: `${rounded}%`,
      className: "bg-emerald-50 text-emerald-700 border-emerald-200",
      level: "high",
    };
  }
  if (rounded >= 70) {
    return {
      label: `${rounded}%`,
      className: "bg-amber-50 text-amber-700 border-amber-200",
      level: "medium",
    };
  }
  return {
    label: `${rounded}%`,
    className: "bg-red-50 text-red-700 border-red-200",
    level: "low",
  };
}
