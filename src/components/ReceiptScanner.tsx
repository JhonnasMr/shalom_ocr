"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import CropSelector from "@/components/CropSelector";
import ConfirmForm from "@/components/ConfirmForm";
import BulkUploader from "@/components/BulkUploader";
import BoletasList from "@/components/BoletasList";
import PwaRegistrar from "@/components/PwaRegistrar";
import {
  CropBox,
  DEFAULT_CROP_BOX,
  box1000ToCropBox,
  cropImageForOcr,
  preparePhotoForFastOcr,
} from "@/lib/image";
import { cleanDni, normalizeNombreDisplay } from "@/lib/sanitize";
import { BoletaRecord, OcrPayload, getCredibilidadMeta } from "@/lib/types";

type TabMode = "single" | "bulk" | "list";
type Step = "capture" | "scanning" | "crop" | "confirm" | "success";

export default function ReceiptScanner() {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const fullPhotoPromiseRef = useRef<Promise<{ blob: Blob; previewUrl: string }> | null>(null);
  const fullPhotoUrlRef = useRef<string | null>(null);
  const cropPreviewUrlRef = useRef<string | null>(null);
  const scanRunIdRef = useRef(0);

  const [activeTab, setActiveTab] = useState<TabMode>("single");

  const [step, setStep] = useState<Step>("capture");
  const [fullPhotoBlob, setFullPhotoBlob] = useState<Blob | null>(null);
  const [fullPhotoUrl, setFullPhotoUrl] = useState<string | null>(null);
  const [cropBox, setCropBox] = useState<CropBox>({ ...DEFAULT_CROP_BOX });
  const [cropPreviewUrl, setCropPreviewUrl] = useState<string | null>(null);

  const [dni, setDni] = useState("");
  const [nombrePrincipal, setNombrePrincipal] = useState("");
  const [credibilidad, setCredibilidad] = useState<number | null>(null);
  const [ocrElapsedMs, setOcrElapsedMs] = useState<number | null>(null);
  const [ocrWarning, setOcrWarning] = useState<string | null>(null);

  const [isReadingOcr, setIsReadingOcr] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedRecord, setSavedRecord] = useState<BoletaRecord | null>(null);

  // Estado compartido de la lista de boletas en Supabase
  const [boletas, setBoletas] = useState<BoletaRecord[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [credibilidadColumnMissing, setCredibilidadColumnMissing] = useState(false);
  const [hasLoadedList, setHasLoadedList] = useState(false);

  const replaceFullPhotoUrl = (nextUrl: string | null) => {
    if (fullPhotoUrlRef.current && fullPhotoUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(fullPhotoUrlRef.current);
    }
    fullPhotoUrlRef.current = nextUrl;
    setFullPhotoUrl(nextUrl);
  };

  const replaceCropPreviewUrl = (nextUrl: string | null) => {
    if (cropPreviewUrlRef.current && cropPreviewUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(cropPreviewUrlRef.current);
    }
    cropPreviewUrlRef.current = nextUrl;
    setCropPreviewUrl(nextUrl);
  };

  useEffect(() => {
    return () => {
      if (fullPhotoUrlRef.current) URL.revokeObjectURL(fullPhotoUrlRef.current);
      if (cropPreviewUrlRef.current) URL.revokeObjectURL(cropPreviewUrlRef.current);
    };
  }, []);

  const fetchBoletas = useCallback(async () => {
    setIsLoadingList(true);
    setListError(null);
    try {
      const response = await fetch("/api/boletas?limit=200", {
        cache: "no-store",
      });
      const payload = (await response.json()) as {
        records?: BoletaRecord[];
        error?: string;
        credibilidad_column_missing?: boolean;
      };
      if (!response.ok) {
        throw new Error(payload.error || "No se pudo cargar la lista de boletas.");
      }
      setBoletas(payload.records ?? []);
      setCredibilidadColumnMissing(Boolean(payload.credibilidad_column_missing));
      setHasLoadedList(true);
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Error inesperado al cargar la lista."
      );
    } finally {
      setIsLoadingList(false);
    }
  }, []);

  // Carga la lista la primera vez que se abre la pestaña "Boletas"
  useEffect(() => {
    if (activeTab === "list" && !hasLoadedList && !isLoadingList) {
      void fetchBoletas();
    }
  }, [activeTab, hasLoadedList, isLoadingList, fetchBoletas]);

  const handleRecordSaved = useCallback(
    (record: BoletaRecord, columnMissing?: boolean) => {
      if (columnMissing) setCredibilidadColumnMissing(true);
      setBoletas((prev) => [
        record,
        ...prev.filter((item) => item.id !== record.id),
      ]);
    },
    []
  );

  const handleRecordUpdated = useCallback(
    (updated: BoletaRecord, columnMissing?: boolean) => {
      if (columnMissing) setCredibilidadColumnMissing(true);
      setBoletas((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
    },
    []
  );

  const resetAll = () => {
    scanRunIdRef.current += 1;
    fullPhotoPromiseRef.current = null;
    setStep("capture");
    setFullPhotoBlob(null);
    replaceFullPhotoUrl(null);
    setCropBox({ ...DEFAULT_CROP_BOX });
    replaceCropPreviewUrl(null);
    setDni("");
    setNombrePrincipal("");
    setCredibilidad(null);
    setOcrElapsedMs(null);
    setOcrWarning(null);
    setIsReadingOcr(false);
    setIsSaving(false);
    setError(null);
    setSavedRecord(null);
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const runId = ++scanRunIdRef.current;
    const totalStart = performance.now();

    const rawPreviewUrl = URL.createObjectURL(file);
    replaceFullPhotoUrl(rawPreviewUrl);
    replaceCropPreviewUrl(null);
    setFullPhotoBlob(null);
    setCropBox({ ...DEFAULT_CROP_BOX });
    setDni("");
    setNombrePrincipal("");
    setCredibilidad(null);
    setOcrElapsedMs(null);
    setOcrWarning(null);
    setError(null);
    setIsReadingOcr(true);
    setStep("scanning");

    try {
      const { ocrBlob, fullPhotoPromise } = await preparePhotoForFastOcr(file);
      fullPhotoPromiseRef.current = fullPhotoPromise;

      const ocrRequest = (async () => {
        const formData = new FormData();
        formData.append("image", ocrBlob, "boleta_auto.jpg");
        formData.append("mode", "auto");

        const response = await fetch("/api/ocr", {
          method: "POST",
          body: formData,
        });
        const payload = (await response.json()) as OcrPayload;
        if (!response.ok) {
          throw new Error(payload.error || "No se pudo leer la boleta.");
        }
        return payload;
      })();

      fullPhotoPromise
        .then(({ blob, previewUrl }) => {
          if (scanRunIdRef.current !== runId) {
            URL.revokeObjectURL(previewUrl);
            return;
          }
          setFullPhotoBlob(blob);
          replaceFullPhotoUrl(previewUrl);
        })
        .catch(() => {
          // Si falla el reescalado, se reportará al guardar
        });

      const payload = await ocrRequest;
      if (scanRunIdRef.current !== runId) return;

      const detectedDni = cleanDni(payload.dni);
      const detectedNombre = normalizeNombreDisplay(payload.nombre_principal);
      setDni(detectedDni);
      setNombrePrincipal(detectedNombre);
      setCredibilidad(
        typeof payload.credibilidad === "number" ? payload.credibilidad : null
      );

      if (payload.box) {
        const detectedBox = box1000ToCropBox(payload.box);
        setCropBox(detectedBox);
        try {
          const { previewUrl } = await cropImageForOcr(ocrBlob, detectedBox, 900, 0.85);
          if (scanRunIdRef.current === runId) {
            replaceCropPreviewUrl(previewUrl);
          } else {
            URL.revokeObjectURL(previewUrl);
          }
        } catch {
          // Fallback a foto completa
        }
      }

      const totalMs = Math.round(performance.now() - totalStart);
      setOcrElapsedMs(totalMs);

      if (!detectedDni) {
        setOcrWarning(
          "No se detectó el DNI automáticamente. Puedes ingresarlo abajo o tocar \"Ajustar zona\"."
        );
      }

      setStep("confirm");
    } catch (err) {
      if (scanRunIdRef.current !== runId) return;
      const msg =
        err instanceof Error
          ? err.message
          : "No se pudo leer automáticamente la boleta.";
      setOcrWarning(`${msg} Puedes ingresar los datos manualmente o tocar "Ajustar zona".`);
      setStep("confirm");
    } finally {
      if (scanRunIdRef.current === runId) {
        setIsReadingOcr(false);
      }
    }
  };

  const handleManualCropOcr = async () => {
    const source = fullPhotoBlob || fullPhotoUrl;
    if (!source || isReadingOcr) return;

    const totalStart = performance.now();
    setError(null);
    setOcrWarning(null);
    setIsReadingOcr(true);
    try {
      const { blob: croppedBlob, previewUrl } = await cropImageForOcr(
        source,
        cropBox
      );
      replaceCropPreviewUrl(previewUrl);

      const formData = new FormData();
      formData.append("image", croppedBlob, "destinatario_crop.jpg");
      formData.append("mode", "crop");

      const response = await fetch("/api/ocr", {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json()) as OcrPayload;
      if (!response.ok) {
        throw new Error(payload.error || "No se pudo leer el bloque recortado.");
      }

      const detectedDni = cleanDni(payload.dni);
      setDni(detectedDni);
      setNombrePrincipal(normalizeNombreDisplay(payload.nombre_principal));
      setCredibilidad(
        typeof payload.credibilidad === "number" ? payload.credibilidad : null
      );
      setOcrElapsedMs(Math.round(performance.now() - totalStart));
      if (!detectedDni) {
        setOcrWarning("No se detectó el DNI en el recorte. Verifícalo manualmente.");
      }
      setStep("confirm");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Error inesperado al ejecutar el OCR."
      );
    } finally {
      setIsReadingOcr(false);
    }
  };

  const handleSave = async () => {
    if (isSaving) return;

    setError(null);
    setIsSaving(true);
    try {
      let blobToSave = fullPhotoBlob;
      if (!blobToSave && fullPhotoPromiseRef.current) {
        const prepared = await fullPhotoPromiseRef.current;
        blobToSave = prepared.blob;
        setFullPhotoBlob(blobToSave);
      }

      if (!blobToSave) {
        throw new Error("No se encontró la foto para guardar. Intenta capturarla de nuevo.");
      }

      const formData = new FormData();
      formData.append("image", blobToSave, "boleta.jpg");
      formData.append("dni", cleanDni(dni));
      formData.append("nombre_principal", normalizeNombreDisplay(nombrePrincipal));
      if (credibilidad !== null) {
        formData.append("credibilidad", String(credibilidad));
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
        throw new Error(payload.error || "No se pudo guardar en Supabase.");
      }

      setSavedRecord(payload.record);
      handleRecordSaved(payload.record, payload.credibilidad_column_missing);
      setStep("success");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Error inesperado al guardar en Supabase."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const openBoletasList = () => {
    setActiveTab("list");
    void fetchBoletas();
  };

  const isConfirmOrSuccess = step === "confirm" || step === "success";
  const savedCredMeta = getCredibilidadMeta(savedRecord?.credibilidad);

  return (
    <main className="safe-app-padding mx-auto flex min-h-[100dvh] w-full max-w-lg flex-col">
      {/* Banner / registro PWA instalable */}
      <PwaRegistrar />

      {/* Encabezado minimalista con logo */}
      <header className="mb-4 text-center">
        <div className="flex items-center justify-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icons/icon.svg"
            alt="Logo Registro de Boletas"
            className="h-9 w-9 shrink-0 rounded-xl shadow-sm"
          />
          <div className="text-left">
            <h1 className="text-lg font-extrabold leading-tight tracking-tight text-slate-900">
              Registro de Boletas
            </h1>
            <p className="text-[11px] leading-tight text-slate-500">
              OCR automático de <strong className="text-slate-700">DATOS DEL DESTINATARIO</strong>
            </p>
          </div>
        </div>

        {/* Navegación por pestañas */}
        <nav
          aria-label="Modos de registro"
          className="mt-3.5 grid grid-cols-3 gap-1 rounded-2xl bg-slate-200/75 p-1 text-xs font-bold"
        >
          <button
            type="button"
            onClick={() => setActiveTab("single")}
            className={`rounded-xl px-2 py-2 transition ${
              activeTab === "single"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Individual
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("bulk")}
            className={`rounded-xl px-2 py-2 transition ${
              activeTab === "bulk"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Carga masiva
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("list")}
            className={`flex items-center justify-center gap-1 rounded-xl px-2 py-2 transition ${
              activeTab === "list"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <span>Boletas</span>
            {boletas.length > 0 && (
              <span className="rounded-full bg-slate-900 px-1.5 py-0.5 text-[10px] leading-none text-white">
                {boletas.length}
              </span>
            )}
          </button>
        </nav>

        {/* Indicador de pasos (solo modo individual) */}
        {activeTab === "single" && (
          <div className="mt-3 flex items-center justify-center gap-2 text-[11px] font-semibold">
            <span
              className={`rounded-full px-2.5 py-0.5 ${
                step === "capture" || step === "scanning"
                  ? "bg-slate-900 text-white"
                  : "bg-slate-200 text-slate-600"
              }`}
            >
              1. Foto
            </span>
            <span className="text-slate-300">›</span>
            <span
              className={`rounded-full px-2.5 py-0.5 ${
                isConfirmOrSuccess
                  ? "bg-emerald-600 text-white"
                  : step === "crop"
                  ? "bg-red-600 text-white"
                  : "bg-slate-200 text-slate-600"
              }`}
            >
              2. Confirmar y guardar
            </span>
          </div>
        )}
      </header>

      {/* Inputs ocultos para modo individual */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileChange}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* ==================== PESTAÑA 1: INDIVIDUAL ==================== */}
      {activeTab === "single" && (
        <>
          {step === "capture" && (
            <section className="flex flex-1 flex-col justify-center space-y-5">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="flex flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-blue-400 bg-blue-50/70 px-6 py-12 text-center shadow-sm transition hover:bg-blue-50 active:scale-[0.99]"
              >
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-md">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-8 w-8"
                    aria-hidden="true"
                  >
                    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                    <circle cx="12" cy="13" r="3" />
                  </svg>
                </div>
                <div>
                  <span className="block text-lg font-bold text-slate-900">
                    Tomar foto de la boleta
                  </span>
                  <span className="mt-1 block text-xs text-slate-600">
                    Se detectará y leerá el destinatario automáticamente.
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="w-full rounded-2xl border border-slate-300 bg-white px-5 py-3.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.99]"
              >
                Elegir imagen de la galería
              </button>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600 shadow-sm">
                <p className="font-semibold text-slate-800">Flujo rápido:</p>
                <p className="mt-1">
                  Toma la foto completa y en segundos verás el{" "}
                  <strong className="text-slate-800">DNI</strong>,{" "}
                  <strong className="text-slate-800">Nombre</strong> y su{" "}
                  <strong className="text-emerald-700">% de credibilidad</strong>{" "}
                  para confirmar y guardar.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
                >
                  {error}
                </div>
              )}
            </section>
          )}

          {step === "scanning" && fullPhotoUrl && (
            <section className="flex flex-1 flex-col justify-center space-y-4">
              <div className="relative overflow-hidden rounded-3xl bg-slate-900 shadow-md">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={fullPhotoUrl}
                  alt="Boleta siendo analizada"
                  className="max-h-[62vh] w-full object-contain opacity-85"
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/35 px-6 text-center backdrop-blur-[1px]">
                  <div className="rounded-2xl bg-white/95 px-5 py-4 shadow-lg">
                    <div className="mx-auto mb-2.5 h-7 w-7 animate-spin rounded-full border-[3px] border-blue-600 border-t-transparent" />
                    <p className="text-sm font-bold text-slate-900">
                      Leyendo destinatario...
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Ubicando <strong className="text-slate-700">DATOS DEL DESTINATARIO</strong>
                    </p>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={resetAll}
                className="w-full rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.99]"
              >
                Cancelar
              </button>
            </section>
          )}

          {step === "crop" && fullPhotoUrl && (
            <section className="space-y-4">
              <CropSelector
                imageUrl={fullPhotoUrl}
                cropBox={cropBox}
                onChange={setCropBox}
                disabled={isReadingOcr}
              />

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
                >
                  {error}
                </div>
              )}

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={handleManualCropOcr}
                  disabled={isReadingOcr}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-red-600 px-5 py-4 text-base font-bold text-white shadow-md transition hover:bg-red-700 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-400"
                >
                  {isReadingOcr ? (
                    <>
                      <span className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                      Leyendo zona...
                    </>
                  ) : (
                    "Releer esta zona"
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep("confirm");
                  }}
                  disabled={isReadingOcr}
                  className="w-full rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.99] disabled:opacity-50"
                >
                  Volver a confirmación
                </button>
              </div>
            </section>
          )}

          {step === "confirm" && fullPhotoUrl && (
            <section>
              <ConfirmForm
                fullPhotoUrl={fullPhotoUrl}
                cropPreviewUrl={cropPreviewUrl}
                dni={dni}
                nombrePrincipal={nombrePrincipal}
                credibilidad={credibilidad}
                ocrElapsedMs={ocrElapsedMs}
                ocrWarning={ocrWarning}
                onDniChange={setDni}
                onNombreChange={setNombrePrincipal}
                onSave={handleSave}
                onRetry={resetAll}
                onBackToCrop={() => {
                  setError(null);
                  setStep("crop");
                }}
                isSaving={isSaving}
                error={error}
              />
            </section>
          )}

          {step === "success" && savedRecord && (
            <section className="flex flex-1 flex-col justify-center space-y-5">
              <div className="rounded-3xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
                <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-7 w-7"
                    aria-hidden="true"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </div>
                <h2 className="text-lg font-bold text-slate-900">
                  ¡Boleta guardada!
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Imagen almacenada en Storage y registrada en <code>boletas_envios</code>.
                </p>

                <div className="mt-4 space-y-2 rounded-2xl bg-slate-50 p-3 text-left text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-slate-500">DNI: </span>
                      <span className="font-mono font-bold text-slate-900">
                        {savedRecord.dni}
                      </span>
                    </div>
                    {typeof savedRecord.credibilidad === "number" && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${savedCredMeta.className}`}
                      >
                        {savedCredMeta.label}
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="font-semibold text-slate-500">Nombre: </span>
                    <span className="font-medium text-slate-900">
                      {savedRecord.nombre_principal || "SIN_NOMBRE"}
                    </span>
                  </div>
                  <div>
                    <span className="block font-semibold text-slate-500">
                      Archivo en Storage:
                    </span>
                    <code className="block break-all font-mono text-[11px] font-semibold text-slate-800">
                      {savedRecord.storage_path}
                    </code>
                  </div>
                </div>

                {savedRecord.public_url && (
                  <a
                    href={savedRecord.public_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-4 inline-block text-xs font-semibold text-blue-600 underline underline-offset-2 hover:text-blue-700"
                  >
                    Abrir imagen subida
                  </a>
                )}
              </div>

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={resetAll}
                  className="w-full rounded-2xl bg-slate-900 px-5 py-4 text-base font-bold text-white shadow-md transition hover:bg-slate-800 active:scale-[0.99]"
                >
                  Capturar otra boleta
                </button>
                <button
                  type="button"
                  onClick={openBoletasList}
                  className="w-full rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.99]"
                >
                  Ver lista de boletas
                </button>
              </div>
            </section>
          )}
        </>
      )}

      {/* ==================== PESTAÑA 2: CARGA MASIVA ==================== */}
      {activeTab === "bulk" && (
        <BulkUploader
          onBoletaSaved={handleRecordSaved}
          onOpenList={openBoletasList}
        />
      )}

      {/* ==================== PESTAÑA 3: LISTA EDITABLE ==================== */}
      {activeTab === "list" && (
        <BoletasList
          records={boletas}
          isLoading={isLoadingList}
          error={listError}
          columnMissing={credibilidadColumnMissing}
          onRefresh={() => void fetchBoletas()}
          onRecordUpdated={handleRecordUpdated}
        />
      )}
    </main>
  );
}
