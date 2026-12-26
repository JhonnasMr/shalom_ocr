/**
 * Coordenadas normalizadas (0..1) del recuadro de recorte sobre la imagen.
 */
export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Zona por defecto donde suele ubicarse "DATOS DEL DESTINATARIO" en la boleta de referencia.
 */
export const DEFAULT_CROP_BOX: CropBox = {
  x: 0.1,
  y: 0.44,
  w: 0.8,
  h: 0.16,
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Convierte [ymin, xmin, ymax, xmax] (0..1000) devuelto por el OCR en CropBox (0..1)
 * añadiendo un pequeño margen para no recortar bordes del texto.
 */
export function box1000ToCropBox(
  box: [number, number, number, number],
  padX = 0.02,
  padY = 0.015
): CropBox {
  const [ymin, xmin, ymax, xmax] = box;
  const x1 = clamp01(xmin / 1000 - padX);
  const y1 = clamp01(ymin / 1000 - padY);
  const x2 = clamp01(xmax / 1000 + padX);
  const y2 = clamp01(ymax / 1000 + padY);
  return {
    x: x1,
    y: y1,
    w: Math.max(0.05, x2 - x1),
    h: Math.max(0.04, y2 - y1),
  };
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo cargar la imagen."));
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("No se pudo generar la imagen."));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

async function decodeDrawable(
  source: Blob | File
): Promise<{
  drawable: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(source, {
        imageOrientation: "from-image",
      });
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback a HTMLImageElement en navegadores con soporte parcial
    }
  }

  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await loadImageElement(objectUrl);
    return {
      drawable: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function renderScaledJpeg(
  drawable: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxDimension: number,
  quality: number
): Promise<Blob> {
  const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No se pudo inicializar el canvas.");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(drawable, 0, 0, width, height);

  return canvasToBlob(canvas, "image/jpeg", quality);
}

/**
 * Decodifica una sola vez la foto y devuelve primero la versión liviana para OCR
 * (para enviar la petición inmediatamente) y una función/promesa para generar la foto
 * completa de Storage en paralelo sin frenar la lectura OCR.
 */
export async function preparePhotoForFastOcr(file: File): Promise<{
  ocrBlob: Blob;
  fullPhotoPromise: Promise<{ blob: Blob; previewUrl: string }>;
}> {
  const decoded = await decodeDrawable(file);

  // 1. Generar primero el JPEG compacto para disparar /api/ocr de inmediato
  const ocrBlob = await renderScaledJpeg(
    decoded.drawable,
    decoded.width,
    decoded.height,
    1280,
    0.8
  );

  // 2. Generar en segundo plano (mientras viaja la red) la foto completa para Supabase
  const fullPhotoPromise = renderScaledJpeg(
    decoded.drawable,
    decoded.width,
    decoded.height,
    1600,
    0.82
  )
    .then((blob) => ({
      blob,
      previewUrl: URL.createObjectURL(blob),
    }))
    .finally(() => {
      decoded.cleanup();
    });

  return { ocrBlob, fullPhotoPromise };
}

/**
 * Recorta exclusivamente el recuadro seleccionado y devuelve un Blob JPEG optimizado para OCR.
 * Escala hacia arriba si el recorte es pequeño para mejorar la nitidez de lectura.
 */
export async function cropImageForOcr(
  source: Blob | string,
  box: CropBox,
  maxWidth = 1400,
  quality = 0.88
): Promise<{ blob: Blob; previewUrl: string }> {
  let blob: Blob;
  let cleanup: () => void = () => {};
  let drawable: CanvasImageSource;
  let natW: number;
  let natH: number;

  if (typeof source === "string") {
    const img = await loadImageElement(source);
    drawable = img;
    natW = img.naturalWidth;
    natH = img.naturalHeight;
  } else {
    const decoded = await decodeDrawable(source);
    drawable = decoded.drawable;
    natW = decoded.width;
    natH = decoded.height;
    cleanup = decoded.cleanup;
  }

  try {
    const sx = Math.max(0, Math.min(natW - 1, Math.round(box.x * natW)));
    const sy = Math.max(0, Math.min(natH - 1, Math.round(box.y * natH)));
    const sw = Math.max(1, Math.min(natW - sx, Math.round(box.w * natW)));
    const sh = Math.max(1, Math.min(natH - sy, Math.round(box.h * natH)));

    let outW = sw;
    let outH = sh;

    if (outW > maxWidth) {
      const ratio = maxWidth / outW;
      outW = Math.round(outW * ratio);
      outH = Math.round(outH * ratio);
    } else if (outW < 700) {
      const ratio = Math.min(2, 700 / outW);
      outW = Math.round(outW * ratio);
      outH = Math.round(outH * ratio);
    }

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No se pudo inicializar el canvas de recorte.");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(drawable, sx, sy, sw, sh, 0, 0, outW, outH);

    blob = await canvasToBlob(canvas, "image/jpeg", quality);
  } finally {
    cleanup();
  }

  return { blob, previewUrl: URL.createObjectURL(blob) };
}
