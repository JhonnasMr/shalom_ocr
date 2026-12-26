"use client";

import React, { useEffect, useRef, useState } from "react";
import CropSelector from "@/components/CropSelector";
import ConfirmForm from "@/components/ConfirmForm";
import {
  CropBox,
  DEFAULT_CROP_BOX,
  box1000ToCropBox,
  cropImageForOcr,
  preparePhotoForFastOcr,
} from "@/lib/image";
import { cleanDni, normalizeNombreDisplay } from "@/lib/sanitize";

type Step = "capture" | "scanning" | "crop" | "confirm" | "success";

interface SavedRecord {
  id: string;
  dni: string;
  nombre_principal: string | null;
  storage_path: string;
  public_url: string | null;
  created_at: string;
}

interface OcrPayload {
  dni?: string;
  nombre_principal?: string;
  box?: [number, number, number, number] | null;
  elapsed_ms?: number;
  error?: string;
}

export default function ReceiptScanner() {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const fullPhotoPromiseRef = useRef<Promise<{ blob: Blob; previewUrl: string }> | null>(null);
  const fullPhotoUrlRef = useRef<string | null>(null);
  const cropPreviewUrlRef = useRef<string | null>(null);
  const scanRunIdRef = useRef(0);

  const [step, setStep] = useState<Step>("capture");
  const [fullPhotoBlob, setFullPhotoBlob] = useState<Blob | null>(null);
  const [fullPhotoUrl, setFullPhotoUrl] = useState<string | null>(null);
  const [cropBox, setCropBox] = useState<CropBox>({ ...DEFAULT_CROP_BOX });
  const [cropPreviewUrl, setCropPreviewUrl] = useState<string | null>(null);

  const [dni, setDni] = useState("");
  const [nombrePrincipal, setNombrePrincipal] = useState("");
  const [ocrElapsedMs, setOcrElapsedMs] = useState<number | null>(null);
  const [ocrWarning, setOcrWarning] = useState<string | null>(null);

  const [isReadingOcr, setIsReadingOcr] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedRecord, setSavedRecord] = useState<SavedRecord | null>(null);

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

    // Vista previa instantánea mientras se prepara el envío y se lee automáticamente
    const rawPreviewUrl = URL.createObjectURL(file);
    replaceFullPhotoUrl(rawPreviewUrl);
    replaceCropPreviewUrl(null);
    setFullPhotoBlob(null);
    setCropBox({ ...DEFAULT_CROP_BOX });
    setDni("");
    setNombrePrincipal("");
    setOcrElapsedMs(null);
    setOcrWarning(null);
    setError(null);
    setIsReadingOcr(true);
    setStep("scanning");

    try {
      // 1. Decodifica una sola vez y genera el JPEG compacto para OCR primero
      const { ocrBlob, fullPhotoPromise } = await preparePhotoForFastOcr(file);
      fullPhotoPromiseRef.current = fullPhotoPromise;

      // 2. Dispara /api/ocr en paralelo mientras se termina de generar la foto completa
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

      // Mantener sincronizada la foto completa optimizada apenas esté lista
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

      // Recorta automáticamente la vista previa si el modelo ubicó DATOS DEL DESTINATARIO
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
          // Si falla la vista previa recortada, se muestra la foto completa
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

  // Fallback opcional: releer usando un recorte manual si el usuario lo solicita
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

      const response = await fetch("/api/save", {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json()) as {
        record?: SavedRecord;
        error?: string;
      };

      if (!response.ok || !payload.record) {
        throw new Error(payload.error || "No se pudo guardar en Supabase.");
      }

      setSavedRecord(payload.record);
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

  const isConfirmOrSuccess = step === "confirm" || step === "success";

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col px-4 py-5">
      {/* Encabezado minimalista */}
      <header className="mb-5 text-center">
        <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
          Registro de Boletas
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          Lectura automática de <strong className="text-slate-700">DATOS DEL DESTINATARIO</strong>
        </p>

        {/* Indicador simplificado de 2 pasos */}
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
      </header>

      {/* Inputs ocultos */}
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

      {/* Paso 1: Captura */}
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
              Toma la foto completa y en segundos verás listos el{" "}
              <strong className="text-slate-800">DNI</strong> y{" "}
              <strong className="text-slate-800">Nombre</strong> de{" "}
              <strong className="text-red-600">DATOS DEL DESTINATARIO</strong>{" "}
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

      {/* Estado intermedio automático: escaneando la foto sin intervención */}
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

      {/* Ajuste manual opcional (solo si el usuario toca "Ajustar zona") */}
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

      {/* Paso 2: Confirmación y guardado */}
      {step === "confirm" && fullPhotoUrl && (
        <section>
          <ConfirmForm
            fullPhotoUrl={fullPhotoUrl}
            cropPreviewUrl={cropPreviewUrl}
            dni={dni}
            nombrePrincipal={nombrePrincipal}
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

      {/* Guardado exitoso */}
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
              <div>
                <span className="font-semibold text-slate-500">DNI: </span>
                <span className="font-mono font-bold text-slate-900">
                  {savedRecord.dni}
                </span>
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

          <button
            type="button"
            onClick={resetAll}
            className="w-full rounded-2xl bg-slate-900 px-5 py-4 text-base font-bold text-white shadow-md transition hover:bg-slate-800 active:scale-[0.99]"
          >
            Capturar otra boleta
          </button>
        </section>
      )}
    </main>
  );
}
