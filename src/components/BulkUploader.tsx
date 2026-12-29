"use client";

import React, { useEffect, useRef, useState } from "react";
import { preparePhotoForFastOcr } from "@/lib/image";
import { cleanDni, isValidDni, normalizeNombreDisplay } from "@/lib/sanitize";
import { BoletaRecord, OcrPayload, getCredibilidadMeta } from "@/lib/types";

type BulkItemStatus =
  | "pending"
  | "ocr"
  | "ready"
  | "saving"
  | "saved"
  | "needs_review"
  | "error";

interface BulkItem {
  id: string;
  fileName: string;
  previewUrl: string;
  status: BulkItemStatus;
  dni: string;
  nombrePrincipal: string;
  credibilidad: number | null;
  error?: string;
  savedRecord?: BoletaRecord;
}

interface BulkUploaderProps {
  onBoletaSaved: (record: BoletaRecord, columnMissing?: boolean) => void;
  onOpenList: () => void;
}

const CONCURRENCY = 2;

export default function BulkUploader({
  onBoletaSaved,
  onOpenList,
}: BulkUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const filesMapRef = useRef<Map<string, File>>(new Map());
  const fullBlobsMapRef = useRef<Map<string, Blob>>(new Map());
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const itemsRef = useRef<BulkItem[]>([]);
  const isRunningRef = useRef(false);

  const [items, setItems] = useState<BulkItem[]>([]);
  const [autoSave, setAutoSave] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  itemsRef.current = items;

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const updateItem = (id: string, patch: Partial<BulkItem>) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const uploadItemToDb = async (
    id: string,
    dniValue: string,
    nombreValue: string,
    credibilidadValue: number | null
  ) => {
    const cleanedDni = cleanDni(dniValue);
    if (!isValidDni(cleanedDni)) {
      updateItem(id, {
        status: "needs_review",
        dni: cleanedDni,
        error: "Ingresa un DNI válido de 8 dígitos para guardar.",
      });
      return;
    }

    updateItem(id, { status: "saving", error: undefined });

    try {
      let fullBlob = fullBlobsMapRef.current.get(id);
      if (!fullBlob) {
        const originalFile = filesMapRef.current.get(id);
        if (!originalFile) {
          throw new Error("No se encontró la imagen original.");
        }
        const prepared = await preparePhotoForFastOcr(originalFile);
        const fullPrepared = await prepared.fullPhotoPromise;
        fullBlob = fullPrepared.blob;
        URL.revokeObjectURL(fullPrepared.previewUrl);
        fullBlobsMapRef.current.set(id, fullBlob);
      }

      const cleanedNombre = normalizeNombreDisplay(nombreValue);
      const formData = new FormData();
      formData.append("image", fullBlob, "boleta.jpg");
      formData.append("dni", cleanedDni);
      formData.append("nombre_principal", cleanedNombre);
      if (credibilidadValue !== null) {
        formData.append("credibilidad", String(credibilidadValue));
      }

      const response = await fetch("/api/save", {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json()) as {
        record?: BoletaRecord;
        error?: string;
        credibilidad_column_missing?: boolean;
      };

      if (!response.ok || !payload.record) {
        throw new Error(payload.error || "Error al guardar en Supabase.");
      }

      updateItem(id, {
        status: "saved",
        dni: payload.record.dni,
        nombrePrincipal: payload.record.nombre_principal || "",
        credibilidad: payload.record.credibilidad ?? credibilidadValue,
        savedRecord: payload.record,
        error: undefined,
      });
      onBoletaSaved(payload.record, payload.credibilidad_column_missing);
    } catch (err) {
      updateItem(id, {
        status: "error",
        error: err instanceof Error ? err.message : "Error al subir a la base de datos.",
      });
    }
  };

  const processSingleItem = async (id: string, shouldAutoSave: boolean) => {
    const file = filesMapRef.current.get(id);
    if (!file) return;

    updateItem(id, { status: "ocr", error: undefined });

    try {
      const { ocrBlob, fullPhotoPromise } = await preparePhotoForFastOcr(file);
      const fullPromiseHandled = fullPhotoPromise
        .then((res) => {
          URL.revokeObjectURL(res.previewUrl);
          fullBlobsMapRef.current.set(id, res.blob);
          return res.blob;
        })
        .catch(() => null);

      const formData = new FormData();
      formData.append("image", ocrBlob, "boleta_bulk.jpg");
      formData.append("mode", "auto");

      const response = await fetch("/api/ocr", {
        method: "POST",
        body: formData,
      });
      const payload = (await response.json()) as OcrPayload;

      if (!response.ok) {
        throw new Error(payload.error || "No se pudo leer la imagen.");
      }

      const detectedDni = cleanDni(payload.dni);
      const detectedNombre = normalizeNombreDisplay(payload.nombre_principal);
      const credibilidad =
        typeof payload.credibilidad === "number" ? payload.credibilidad : null;

      await fullPromiseHandled;

      if (!isValidDni(detectedDni)) {
        updateItem(id, {
          status: "needs_review",
          dni: detectedDni,
          nombrePrincipal: detectedNombre,
          credibilidad,
          error: "No se detectó un DNI completo de 8 dígitos. Corrígelo y guarda.",
        });
        return;
      }

      updateItem(id, {
        status: shouldAutoSave ? "saving" : "ready",
        dni: detectedDni,
        nombrePrincipal: detectedNombre,
        credibilidad,
        error: undefined,
      });

      if (shouldAutoSave) {
        await uploadItemToDb(id, detectedDni, detectedNombre, credibilidad);
      }
    } catch (err) {
      updateItem(id, {
        status: "error",
        error: err instanceof Error ? err.message : "Error inesperado al leer.",
      });
    }
  };

  const runQueue = async (ids: string[], shouldAutoSave: boolean) => {
    if (ids.length === 0 || isRunningRef.current) return;
    isRunningRef.current = true;
    setIsProcessing(true);

    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(CONCURRENCY, ids.length) },
      async () => {
        while (cursor < ids.length) {
          const currentId = ids[cursor++];
          await processSingleItem(currentId, shouldAutoSave);
        }
      }
    );

    await Promise.all(workers);
    isRunningRef.current = false;
    setIsProcessing(false);
  };

  const enqueueFiles = (fileList: FileList | File[]) => {
    const imageFiles = Array.from(fileList).filter((f) =>
      f.type.startsWith("image/")
    );
    if (imageFiles.length === 0) return;

    const newItems: BulkItem[] = imageFiles.map((file, idx) => {
      const id = `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
      const previewUrl = URL.createObjectURL(file);
      previewUrlsRef.current.add(previewUrl);
      filesMapRef.current.set(id, file);
      return {
        id,
        fileName: file.name,
        previewUrl,
        status: "pending",
        dni: "",
        nombrePrincipal: "",
        credibilidad: null,
      };
    });

    setItems((prev) => [...newItems, ...prev]);
    if (fileInputRef.current) fileInputRef.current.value = "";
    void runQueue(
      newItems.map((i) => i.id),
      autoSave
    );
  };

  const handleSaveAllReady = async () => {
    const readyItems = itemsRef.current.filter(
      (i) => i.status === "ready" && isValidDni(cleanDni(i.dni))
    );
    if (readyItems.length === 0 || isRunningRef.current) return;

    isRunningRef.current = true;
    setIsProcessing(true);
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(CONCURRENCY, readyItems.length) },
      async () => {
        while (cursor < readyItems.length) {
          const item = readyItems[cursor++];
          await uploadItemToDb(
            item.id,
            item.dni,
            item.nombrePrincipal,
            item.credibilidad
          );
        }
      }
    );
    await Promise.all(workers);
    isRunningRef.current = false;
    setIsProcessing(false);
  };

  const clearQueue = () => {
    if (isProcessing) return;
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrlsRef.current.clear();
    filesMapRef.current.clear();
    fullBlobsMapRef.current.clear();
    setItems([]);
  };

  const totalCount = items.length;
  const savedCount = items.filter((i) => i.status === "saved").length;
  const readyCount = items.filter((i) => i.status === "ready").length;
  const reviewCount = items.filter(
    (i) => i.status === "needs_review" || i.status === "error"
  ).length;
  const doneCount = savedCount + readyCount + reviewCount;
  const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  return (
    <section className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => {
          if (e.target.files) enqueueFiles(e.target.files);
        }}
        className="hidden"
      />

      {/* Selector múltiple + drag & drop */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files) enqueueFiles(e.dataTransfer.files);
        }}
        className={`rounded-3xl border-2 border-dashed p-6 text-center transition ${
          isDragging
            ? "border-blue-600 bg-blue-50"
            : "border-blue-300 bg-blue-50/50 hover:bg-blue-50/80"
        }`}
      >
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-6 w-6"
            aria-hidden="true"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        </div>
        <h2 className="text-base font-bold text-slate-900">
          Carga masiva de boletas
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Selecciona varias fotos o arrástralas aquí. Se leerán automáticamente en lotes de {CONCURRENCY}.
        </p>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isProcessing}
          className="mt-4 inline-flex items-center justify-center rounded-2xl bg-blue-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-400"
        >
          Seleccionar varias boletas
        </button>

        <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={autoSave}
            onChange={(e) => setAutoSave(e.target.checked)}
            disabled={isProcessing}
            className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
          />
          <span>Subir automáticamente a Supabase si el DNI es válido</span>
        </label>
      </div>

      {/* Resumen / barra de progreso */}
      {totalCount > 0 && (
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-800">
              Progreso: {doneCount}/{totalCount} ({progressPct}%)
            </span>
            <div className="flex items-center gap-2 text-[11px] font-semibold">
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">
                {savedCount} guardadas
              </span>
              {readyCount > 0 && (
                <span className="rounded-full bg-blue-50 px-2 py-0.5 text-blue-700">
                  {readyCount} listas
                </span>
              )}
              {reviewCount > 0 && (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">
                  {reviewCount} revisar
                </span>
              )}
            </div>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {readyCount > 0 && (
              <button
                type="button"
                onClick={() => void handleSaveAllReady()}
                disabled={isProcessing}
                className="flex-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
              >
                Subir válidas ({readyCount})
              </button>
            )}
            {savedCount > 0 && (
              <button
                type="button"
                onClick={onOpenList}
                className="flex-1 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
              >
                Ver lista de boletas
              </button>
            )}
            {!isProcessing && (
              <button
                type="button"
                onClick={clearQueue}
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Limpiar
              </button>
            )}
          </div>
        </div>
      )}

      {/* Cola de imágenes */}
      {items.length > 0 && (
        <div className="space-y-2.5">
          {items.map((item) => {
            const credMeta = getCredibilidadMeta(item.credibilidad);
            const dniOk = isValidDni(cleanDni(item.dni));
            const editable =
              item.status === "ready" ||
              item.status === "needs_review" ||
              item.status === "error";

            return (
              <article
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm"
              >
                <div className="flex gap-3">
                  {/* Miniatura */}
                  <a
                    href={item.savedRecord?.public_url || item.previewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-20 w-16 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      className="h-full w-full object-cover"
                    />
                  </a>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <p className="truncate text-[11px] font-medium text-slate-500">
                        {item.fileName}
                      </p>

                      {item.credibilidad !== null && (
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${credMeta.className}`}
                        >
                          {credMeta.label}
                        </span>
                      )}
                    </div>

                    {/* Estado */}
                    {item.status === "pending" && (
                      <p className="text-xs font-medium text-slate-500">
                        En cola...
                      </p>
                    )}

                    {(item.status === "ocr" || item.status === "saving") && (
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-blue-600">
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
                        {item.status === "ocr"
                          ? "Leyendo DNI y nombre..."
                          : "Subiendo a Supabase..."}
                      </p>
                    )}

                    {item.status === "saved" && (
                      <div className="space-y-0.5">
                        <p className="text-sm font-bold text-slate-900">
                          <span className="font-mono">{item.dni}</span>
                          <span className="ml-2 inline-flex rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                            Guardada
                          </span>
                        </p>
                        <p className="truncate text-xs font-medium text-slate-600">
                          {item.nombrePrincipal || "SIN_NOMBRE"}
                        </p>
                      </div>
                    )}

                    {editable && (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            placeholder="DNI (8 dígitos)"
                            value={item.dni}
                            onChange={(e) =>
                              updateItem(item.id, { dni: cleanDni(e.target.value) })
                            }
                            className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold outline-none ${
                              dniOk
                                ? "border-emerald-300 focus:border-emerald-500"
                                : "border-amber-300 focus:border-amber-500"
                            }`}
                          />
                          <input
                            type="text"
                            placeholder="NOMBRE PRINCIPAL"
                            value={item.nombrePrincipal}
                            onChange={(e) =>
                              updateItem(item.id, {
                                nombrePrincipal: e.target.value.toUpperCase(),
                              })
                            }
                            onBlur={(e) =>
                              updateItem(item.id, {
                                nombrePrincipal: normalizeNombreDisplay(e.target.value),
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs uppercase outline-none focus:border-blue-500"
                          />
                        </div>

                        {item.error && (
                          <p className="text-[11px] font-medium text-amber-700">
                            {item.error}
                          </p>
                        )}

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={!dniOk}
                            onClick={() =>
                              void uploadItemToDb(
                                item.id,
                                item.dni,
                                item.nombrePrincipal,
                                item.status === "needs_review" ? 100 : item.credibilidad
                              )
                            }
                            className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                          >
                            Guardar en DB
                          </button>
                          {item.status === "error" && (
                            <button
                              type="button"
                              onClick={() => void processSingleItem(item.id, autoSave)}
                              className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Reintentar OCR
                            </button>
                          )}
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
