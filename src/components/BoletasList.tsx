"use client";

import React, { useMemo, useState } from "react";
import { cleanDni, isValidDni, normalizeNombreDisplay } from "@/lib/sanitize";
import { BoletaRecord, getCredibilidadMeta } from "@/lib/types";

interface BoletasListProps {
  records: BoletaRecord[];
  isLoading: boolean;
  error: string | null;
  columnMissing: boolean;
  onRefresh: () => void;
  onRecordUpdated: (updated: BoletaRecord, columnMissing?: boolean) => void;
}

type FilterMode = "all" | "high" | "review";

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("es-PE", {
      timeZone: "America/Lima",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function BoletasList({
  records,
  isLoading,
  error,
  columnMissing,
  onRefresh,
  onRecordUpdated,
}: BoletasListProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDni, setEditDni] = useState("");
  const [editNombre, setEditNombre] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [justSavedId, setJustSavedId] = useState<string | null>(null);

  const startEdit = (record: BoletaRecord) => {
    setEditingId(record.id);
    setEditDni(cleanDni(record.dni));
    setEditNombre(record.nombre_principal || "");
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
  };

  const handleSaveEdit = async (id: string) => {
    const cleaned = cleanDni(editDni);
    if (!isValidDni(cleaned)) {
      setEditError("El DNI debe tener exactamente 8 dígitos.");
      return;
    }

    setSavingId(id);
    setEditError(null);
    try {
      const response = await fetch(`/api/boletas/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dni: cleaned,
          nombre_principal: normalizeNombreDisplay(editNombre),
          credibilidad: 100,
        }),
      });

      const payload = (await response.json()) as {
        record?: BoletaRecord;
        error?: string;
        credibilidad_column_missing?: boolean;
      };

      if (!response.ok || !payload.record) {
        throw new Error(payload.error || "No se pudo actualizar la boleta.");
      }

      onRecordUpdated(payload.record, payload.credibilidad_column_missing);
      setEditingId(null);
      setJustSavedId(id);
      setTimeout(() => {
        setJustSavedId((prev) => (prev === id ? null : prev));
      }, 2200);
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Error inesperado al guardar cambios."
      );
    } finally {
      setSavingId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((rec) => {
      if (filter === "high") {
        if (typeof rec.credibilidad !== "number" || rec.credibilidad < 90) {
          return false;
        }
      } else if (filter === "review") {
        if (typeof rec.credibilidad === "number" && rec.credibilidad >= 90) {
          return false;
        }
      }

      if (!q) return true;
      return (
        rec.dni.toLowerCase().includes(q) ||
        (rec.nombre_principal || "").toLowerCase().includes(q) ||
        rec.storage_path.toLowerCase().includes(q)
      );
    });
  }, [records, query, filter]);

  const highCount = records.filter(
    (r) => typeof r.credibilidad === "number" && r.credibilidad >= 90
  ).length;
  const reviewCount = records.length - highCount;

  return (
    <section className="space-y-3">
      {/* Barra de búsqueda y recarga */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por DNI o nombre..."
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          />
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="shrink-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {isLoading ? "..." : "Actualizar"}
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`rounded-full px-2.5 py-1 transition ${
              filter === "all"
                ? "bg-slate-900 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            Todas ({records.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter("high")}
            className={`rounded-full px-2.5 py-1 transition ${
              filter === "high"
                ? "bg-emerald-600 text-white"
                : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
            }`}
          >
            Alta ≥90% ({highCount})
          </button>
          <button
            type="button"
            onClick={() => setFilter("review")}
            className={`rounded-full px-2.5 py-1 transition ${
              filter === "review"
                ? "bg-amber-500 text-white"
                : "bg-amber-50 text-amber-700 hover:bg-amber-100"
            }`}
          >
            Revisar ({reviewCount})
          </button>
        </div>
      </div>

      {columnMissing && (
        <div
          role="note"
          className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[11px] text-amber-800"
        >
          Para guardar el <strong>% de credibilidad</strong> de forma permanente, ejecuta la actualización de <code className="font-mono font-semibold">supabase/schema.sql</code> en el SQL Editor de Supabase (agrega la columna <code className="font-mono">credibilidad</code> y la política <code className="font-mono">UPDATE</code>).
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700"
        >
          {error}
        </div>
      )}

      {isLoading && records.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-12 text-sm text-slate-500">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
          Cargando boletas...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-10 text-center text-xs text-slate-500">
          {records.length === 0
            ? "Aún no hay boletas registradas."
            : "Ninguna boleta coincide con el filtro actual."}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((record) => {
            const credMeta = getCredibilidadMeta(record.credibilidad);
            const isEditing = editingId === record.id;
            const isSaving = savingId === record.id;
            const editDniOk = isValidDni(cleanDni(editDni));

            return (
              <article
                key={record.id}
                className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm"
              >
                <div className="flex gap-3">
                  {/* Miniatura de imagen */}
                  {record.public_url ? (
                    <a
                      href={record.public_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-20 w-16 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                      title="Abrir imagen completa"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={record.public_url}
                        alt={`Boleta ${record.dni}`}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    </a>
                  ) : (
                    <div className="flex h-20 w-16 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-100 text-[10px] text-slate-400">
                      Sin foto
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    {!isEditing ? (
                      <div className="space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-mono text-base font-extrabold tracking-wide text-slate-900">
                            {record.dni}
                          </span>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold ${credMeta.className}`}
                            title="Credibilidad del OCR"
                          >
                            {credMeta.label}
                          </span>
                        </div>

                        <p className="truncate text-xs font-semibold text-slate-700">
                          {record.nombre_principal || "SIN_NOMBRE"}
                        </p>

                        <p
                          className="truncate font-mono text-[10px] text-slate-400"
                          title={record.storage_path}
                        >
                          {record.storage_path}
                        </p>

                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] text-slate-400">
                            {formatDate(record.created_at)}
                          </span>

                          <div className="flex items-center gap-2">
                            {justSavedId === record.id && (
                              <span className="text-[11px] font-semibold text-emerald-600">
                                Actualizado
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => startEdit(record)}
                              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100"
                            >
                              Editar
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div>
                          <label className="mb-0.5 flex items-center justify-between text-[10px] font-semibold text-slate-500">
                            <span>DNI</span>
                            <span
                              className={
                                editDniOk ? "text-emerald-600" : "text-amber-600"
                              }
                            >
                              {cleanDni(editDni).length}/8
                            </span>
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={editDni}
                            onChange={(e) => setEditDni(cleanDni(e.target.value))}
                            disabled={isSaving}
                            className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-sm font-bold outline-none ${
                              editDniOk
                                ? "border-emerald-400 focus:border-emerald-500"
                                : "border-amber-400 focus:border-amber-500"
                            }`}
                          />
                        </div>

                        <div>
                          <label className="mb-0.5 block text-[10px] font-semibold text-slate-500">
                            Nombre principal
                          </label>
                          <input
                            type="text"
                            value={editNombre}
                            onChange={(e) => setEditNombre(e.target.value.toUpperCase())}
                            onBlur={(e) =>
                              setEditNombre(normalizeNombreDisplay(e.target.value))
                            }
                            disabled={isSaving}
                            placeholder="SIN_NOMBRE"
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs uppercase outline-none focus:border-blue-500"
                          />
                        </div>

                        {editError && (
                          <p className="text-[11px] font-medium text-red-600">
                            {editError}
                          </p>
                        )}

                        <div className="flex items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => void handleSaveEdit(record.id)}
                            disabled={!editDniOk || isSaving}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                          >
                            {isSaving ? "Guardando..." : "Guardar"}
                          </button>
                          <button
                            type="button"
                            onClick={cancelEdit}
                            disabled={isSaving}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
