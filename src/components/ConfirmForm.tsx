"use client";

import React, { useState } from "react";
import {
  buildBaseFilename,
  cleanDni,
  isValidDni,
  normalizeNombreDisplay,
} from "@/lib/sanitize";
import { getCredibilidadMeta } from "@/lib/types";

interface ConfirmFormProps {
  fullPhotoUrl: string;
  cropPreviewUrl: string | null;
  dni: string;
  nombrePrincipal: string;
  credibilidad: number | null;
  ocrElapsedMs: number | null;
  ocrWarning: string | null;
  onDniChange: (value: string) => void;
  onNombreChange: (value: string) => void;
  onSave: () => void;
  onRetry: () => void;
  onBackToCrop: () => void;
  isSaving: boolean;
  error: string | null;
}

export default function ConfirmForm({
  fullPhotoUrl,
  cropPreviewUrl,
  dni,
  nombrePrincipal,
  credibilidad,
  ocrElapsedMs,
  ocrWarning,
  onDniChange,
  onNombreChange,
  onSave,
  onRetry,
  onBackToCrop,
  isSaving,
  error,
}: ConfirmFormProps) {
  const [showFull, setShowFull] = useState(false);

  const cleanedDni = cleanDni(dni);
  const dniOk = isValidDni(cleanedDni);
  const credMeta = getCredibilidadMeta(credibilidad);
  const previewFileName = `${buildBaseFilename(
    dniOk ? cleanedDni : "00000000",
    nombrePrincipal
  )}.jpg`;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dniOk || isSaving) return;
    onSave();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {/* Vista previa de la foto */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="relative flex items-center justify-center bg-slate-900 p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={showFull ? fullPhotoUrl : cropPreviewUrl || fullPhotoUrl}
            alt={showFull ? "Vista previa completa de la boleta" : "Recorte leído por OCR"}
            className="max-h-56 w-auto rounded-lg object-contain"
          />
          {cropPreviewUrl && (
            <button
              type="button"
              onClick={() => setShowFull((prev) => !prev)}
              className="absolute bottom-3 right-3 rounded-full bg-slate-900/80 px-3 py-1 text-xs font-medium text-white backdrop-blur hover:bg-slate-900"
            >
              {showFull ? "Ver zona leída" : "Ver foto completa"}
            </button>
          )}
        </div>

        {/* Barra de estado / acceso rápido al ajuste manual */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-1.5">
            {credibilidad !== null && (
              <span
                className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-bold ${credMeta.className}`}
                title="Nivel de credibilidad estimado del OCR"
              >
                Credibilidad {credMeta.label}
              </span>
            )}
            {ocrElapsedMs !== null && !ocrWarning ? (
              <span className="inline-flex shrink-0 items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                {(ocrElapsedMs / 1000).toFixed(1)} s
              </span>
            ) : credibilidad === null ? (
              <span className="truncate">
                Se guardará la <strong className="text-slate-800">foto completa</strong>.
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onBackToCrop}
            disabled={isSaving}
            className="shrink-0 font-semibold text-blue-600 hover:text-blue-700 disabled:opacity-50"
          >
            Ajustar zona
          </button>
        </div>
      </div>

      {ocrWarning && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-800"
        >
          {ocrWarning}
        </div>
      )}

      {/* Campos editables */}
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <label
            htmlFor="dni-input"
            className="mb-1.5 flex items-center justify-between text-sm font-semibold text-slate-800"
          >
            <span>DNI del Destinatario *</span>
            <span
              className={`text-xs font-medium ${
                dniOk ? "text-emerald-600" : "text-amber-600"
              }`}
            >
              {cleanedDni.length}/8 dígitos
            </span>
          </label>
          <input
            id="dni-input"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Ej: 70361120"
            value={dni}
            onChange={(e) => onDniChange(cleanDni(e.target.value))}
            disabled={isSaving}
            required
            className={`w-full rounded-xl border px-4 py-3.5 text-lg font-bold tracking-widest text-slate-900 outline-none transition ${
              dni.length === 0
                ? "border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                : dniOk
                ? "border-emerald-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
                : "border-amber-400 focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
            }`}
          />
          {!dniOk && dni.length > 0 && (
            <p className="mt-1 text-xs text-amber-700">
              Ingresa exactamente 8 dígitos numéricos.
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="nombre-input"
            className="mb-1.5 flex items-center justify-between text-sm font-semibold text-slate-800"
          >
            <span>Nombre principal</span>
            <span className="text-xs font-normal text-slate-500">Opcional</span>
          </label>
          <input
            id="nombre-input"
            type="text"
            autoComplete="off"
            placeholder="Ej: ALEGRIA MONRROY JENNY ELIZABETH"
            value={nombrePrincipal}
            onChange={(e) => onNombreChange(e.target.value.toUpperCase())}
            onBlur={(e) => onNombreChange(normalizeNombreDisplay(e.target.value))}
            disabled={isSaving}
            className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base font-medium uppercase text-slate-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          />
          <p className="mt-1.5 text-xs text-slate-500">
            Si se deja vacío se guardará como <code className="font-mono">SIN_NOMBRE</code>.
          </p>
        </div>

        {/* Vista previa del nombre de archivo */}
        <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs">
          <span className="block font-medium text-slate-500">
            Nombre del archivo en Supabase:
          </span>
          <code className="mt-0.5 block break-all font-mono font-semibold text-slate-800">
            {previewFileName}
          </code>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
        >
          {error}
        </div>
      )}

      {/* Botones de acción */}
      <div className="space-y-3">
        <button
          type="submit"
          disabled={!dniOk || isSaving}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-5 py-4 text-lg font-bold text-white shadow-md transition hover:bg-emerald-700 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none"
        >
          {isSaving ? (
            <>
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
              Guardando en Supabase...
            </>
          ) : (
            "Confirmar y guardar"
          )}
        </button>

        <button
          type="button"
          onClick={onRetry}
          disabled={isSaving}
          className="w-full rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.99] disabled:opacity-50"
        >
          Tomar otra foto
        </button>
      </div>
    </form>
  );
}
