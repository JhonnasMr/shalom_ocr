import { NextResponse } from "next/server";
import { cleanDni, normalizeNombreDisplay } from "@/lib/sanitize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 8 * 1024 * 1024; // 8 MB

const AUTO_OCR_SYSTEM_PROMPT = `Eres un extractor OCR ultra rápido y estricto para boletas/guías de envío en Perú (ej. Shalom).
Tu ÚNICA tarea es localizar y leer el bloque titulado "DATOS DEL DESTINATARIO" en la imagen completa.

REGLAS OBLIGATORIAS:
1. Primero ubica el rectángulo "box": [ymin, xmin, ymax, xmax] (enteros de 0 a 1000) que encierra el bloque "DATOS DEL DESTINATARIO".
2. Lee ÚNICAMENTE los datos bajo "DATOS DEL DESTINATARIO".
3. IGNORA por completo "DATOS DEL REMITENTE", teléfonos (9 dígitos que empiezan con 9), direcciones, agencias, fechas, códigos QR, precios, montos u otros bloques.
4. Extrae:
   - "box": [ymin, xmin, ymax, xmax] en escala 0..1000 del bloque "DATOS DEL DESTINATARIO". Si no aparece, devuelve [0,0,0,0].
   - "dni": exactamente los 8 dígitos del DNI del destinatario (sin espacios, guiones ni letras). Si no se ve claramente, devuelve "".
   - "nombre_principal": nombre completo del destinatario en MAYÚSCULAS, sin tildes ni caracteres raros (ej: "ALEGRIA MONRROY JENNY ELIZABETH"). Si no se ve claramente, devuelve "".
   - "credibilidad": entero de 0 a 100 indicando qué tan seguro estás de que el DNI (8 dígitos) y el nombre fueron leídos sin errores. Usa 95-100 solo si el texto es totalmente nítido y sin ambigüedad; 70-94 si hay ligera borrosidad, sombra, inclinación o algún carácter dudoso; 0-69 si está muy borroso, recortado, reflejado o incompleto.
5. No confundas el número de Teléfono (9 dígitos) con el DNI (8 dígitos).
6. Responde EXCLUSIVAMENTE JSON válido.`;

const CROP_OCR_SYSTEM_PROMPT = `Eres un extractor OCR ultra rápido y estricto para boletas/guías de envío en Perú.
La imagen ya está recortada en el bloque "DATOS DEL DESTINATARIO".

REGLAS OBLIGATORIAS:
1. Lee ÚNICAMENTE "dni" (exactamente 8 dígitos, sin espacios ni guiones; NO confundir con teléfono de 9 dígitos) y "nombre_principal" (MAYÚSCULAS, sin tildes ni caracteres raros).
2. Incluye "credibilidad": entero de 0 a 100 indicando qué tan seguro estás de la lectura exacta del DNI y nombre (95-100 si es totalmente nítido; 70-94 si hay leve duda; 0-69 si está borroso o incompleto).
3. IGNORA "DATOS DEL REMITENTE", teléfonos, direcciones, QR, montos u otros datos.
4. Si algún campo no se ve claramente, devuelve "".
5. Responde EXCLUSIVAMENTE JSON válido.`;

type Bbox1000 = [number, number, number, number];

interface OcrResult {
  dni: string;
  nombre_principal: string;
  box: Bbox1000 | null;
  credibilidad: number;
  elapsed_ms?: number;
}

function sanitizeCredibilidad(
  raw: unknown,
  dni: string,
  nombre: string
): number {
  const validDni = /^\d{8}$/.test(dni);
  let score: number;

  if (typeof raw === "number" && Number.isFinite(raw)) {
    score = raw;
  } else if (typeof raw === "string" && raw.trim() !== "") {
    const parsedNum = Number(raw.replace("%", "").trim());
    score = Number.isFinite(parsedNum) ? parsedNum : validDni ? (nombre ? 85 : 70) : 30;
  } else {
    score = validDni ? (nombre ? 85 : 70) : 30;
  }

  // Si el valor vino en escala 0..1 lo pasamos a 0..100
  if (score > 0 && score <= 1) {
    score *= 100;
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  // Reglas de coherencia: nunca reportar alta credibilidad si el DNI no tiene 8 dígitos
  if (!validDni) {
    score = Math.min(score, dni.length > 0 ? 45 : 15);
  } else if (!nombre) {
    score = Math.min(score, 75);
  }

  return score;
}

function sanitizeBox(raw: unknown): Bbox1000 | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const nums = raw.map((v) => (typeof v === "number" ? v : Number(v)));
  if (nums.some((n) => !Number.isFinite(n))) return null;

  const ymin = Math.max(0, Math.min(1000, Math.round(nums[0])));
  const xmin = Math.max(0, Math.min(1000, Math.round(nums[1])));
  const ymax = Math.max(0, Math.min(1000, Math.round(nums[2])));
  const xmax = Math.max(0, Math.min(1000, Math.round(nums[3])));

  if (ymax - ymin < 25 || xmax - xmin < 80) return null;
  return [ymin, xmin, ymax, xmax];
}

function parseOcrJson(rawText: string): OcrResult {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error("El modelo OCR no devolvió un JSON válido.");
    }
    parsed = JSON.parse(match[0]);
  }

  const rawDni =
    typeof parsed.dni === "string" || typeof parsed.dni === "number"
      ? String(parsed.dni)
      : "";
  const rawNombre =
    typeof parsed.nombre_principal === "string"
      ? parsed.nombre_principal
      : typeof parsed.nombre === "string"
      ? parsed.nombre
      : "";

  const cleanedDni = cleanDni(rawDni);
  const cleanedNombre = normalizeNombreDisplay(rawNombre);

  return {
    dni: cleanedDni,
    nombre_principal: cleanedNombre,
    box: sanitizeBox(parsed.box),
    credibilidad: sanitizeCredibilidad(parsed.credibilidad, cleanedDni, cleanedNombre),
  };
}

async function runGeminiOcr(
  base64Image: string,
  mimeType: string,
  apiKey: string,
  model: string,
  mode: "auto" | "crop"
): Promise<OcrResult> {
  const endpoint = "https://generativelanguage.googleapis.com/v1/interactions";
  const normalizedModel = model.replace(/^models\//, "");
  const isAuto = mode === "auto";

  const schema = isAuto
    ? {
        type: "object",
        properties: {
          box: {
            type: "array",
            items: { type: "integer" },
            minItems: 4,
            maxItems: 4,
          },
          dni: { type: "string" },
          nombre_principal: { type: "string" },
          credibilidad: { type: "integer" },
        },
        required: ["box", "dni", "nombre_principal", "credibilidad"],
      }
    : {
        type: "object",
        properties: {
          dni: { type: "string" },
          nombre_principal: { type: "string" },
          credibilidad: { type: "integer" },
        },
        required: ["dni", "nombre_principal", "credibilidad"],
      };

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      "Api-Revision": "2026-05-20",
    },
    body: JSON.stringify({
      model: normalizedModel,
      store: false,
      system_instruction: isAuto ? AUTO_OCR_SYSTEM_PROMPT : CROP_OCR_SYSTEM_PROMPT,
      generation_config: {
        thinking_level: "minimal",
        max_output_tokens: isAuto ? 200 : 140,
      },
      input: [
        {
          type: "image",
          mime_type: mimeType,
          data: base64Image,
          resolution: isAuto ? "high" : "medium",
        },
        {
          type: "text",
          text: isAuto
            ? "Ubica DATOS DEL DESTINATARIO y devuelve JSON con box, dni, nombre_principal y credibilidad (0..100)."
            : "Devuelve JSON con dni, nombre_principal y credibilidad (0..100).",
        },
      ],
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema,
      },
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Error de OCR (Gemini ${response.status}): ${detail.slice(0, 300)}`);
  }

  const data = (await response.json()) as {
    status?: string;
    error?: { message?: string };
    steps?: Array<{
      type?: string;
      content?: Array<{
        type?: string;
        text?: string;
      }>;
    }>;
  };

  if (data.status === "failed") {
    throw new Error(
      `Error de OCR (Gemini): ${data.error?.message || "La interacción falló."}`
    );
  }

  const modelOutputSteps = (data.steps ?? []).filter(
    (step) => step.type === "model_output"
  );
  const lastModelStep = modelOutputSteps[modelOutputSteps.length - 1];
  const text = (lastModelStep?.content ?? [])
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("");

  if (!text) {
    throw new Error("Gemini no devolvió texto para la imagen enviada.");
  }

  return parseOcrJson(text);
}

async function runOpenAiOcr(
  base64Image: string,
  mimeType: string,
  apiKey: string,
  model: string,
  mode: "auto" | "crop"
): Promise<OcrResult> {
  const isAuto = mode === "auto";
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: isAuto ? AUTO_OCR_SYSTEM_PROMPT : CROP_OCR_SYSTEM_PROMPT,
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: isAuto
                ? "Ubica DATOS DEL DESTINATARIO y devuelve JSON con box ([ymin,xmin,ymax,xmax] 0..1000), dni, nombre_principal y credibilidad (0..100)."
                : "Extrae solo dni, nombre_principal y credibilidad (0..100) del bloque DATOS DEL DESTINATARIO en formato JSON.",
            },
            {
              type: "image_url",
              image_url: {
                url: `data:${mimeType};base64,${base64Image}`,
                detail: "high",
              },
            },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Error de OCR (OpenAI ${response.status}): ${detail.slice(0, 300)}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string;
      };
    }>;
  };

  const text = data.choices?.[0]?.message?.content ?? "";
  if (!text) {
    throw new Error("OpenAI no devolvió texto para el recorte enviado.");
  }

  return parseOcrJson(text);
}

export async function POST(request: Request) {
  try {
    const apiKey = process.env.OCR_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "Falta configurar OCR_API_KEY en el servidor." },
        { status: 500 }
      );
    }

    const formData = await request.formData();
    const file = formData.get("image");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "No se recibió la imagen recortada." },
        { status: 400 }
      );
    }

    const mimeType = file.type || "image/jpeg";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return NextResponse.json(
        { error: "Formato no soportado. Usa JPG, PNG o WebP." },
        { status: 400 }
      );
    }

    if (file.size === 0 || file.size > MAX_BYTES) {
      return NextResponse.json(
        { error: "La imagen recortada debe pesar entre 1 byte y 8 MB." },
        { status: 400 }
      );
    }

    const rawMode = formData.get("mode");
    const mode: "auto" | "crop" = rawMode === "crop" ? "crop" : "auto";

    const buffer = Buffer.from(await file.arrayBuffer());
    const base64Image = buffer.toString("base64");

    const provider = (process.env.OCR_PROVIDER || "gemini").toLowerCase();
    const model =
      process.env.OCR_MODEL?.trim() ||
      (provider === "openai" ? "gpt-4o-mini" : "gemini-3.5-flash-lite");

    const startedAt = Date.now();
    const result =
      provider === "openai"
        ? await runOpenAiOcr(base64Image, mimeType, apiKey, model, mode)
        : await runGeminiOcr(base64Image, mimeType, apiKey, model, mode);
    const elapsed_ms = Date.now() - startedAt;

    return NextResponse.json({ ...result, elapsed_ms }, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Error inesperado al procesar el OCR.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
