# Registro de Boletas (OCR Focalizado + Supabase)

Aplicación web minimalista y rápida (Next.js App Router + Tailwind CSS) pensada para celular. Permite tomar la foto de una boleta/guía de envío, detectar y leer automáticamente la zona de **DATOS DEL DESTINATARIO** en un solo paso (`dni`, `nombre_principal` y su vista previa recortada), confirmar/editar y guardar la **foto completa** en Supabase Storage + metadata en `boletas_envios`. Incluye opción **"Ajustar zona"** como respaldo manual.

## 1. Configurar Supabase

1. Abre el **SQL Editor** en tu proyecto de Supabase.
2. Ejecuta el contenido completo de [`supabase/schema.sql`](./supabase/schema.sql). Esto crea/actualiza:
   - La tabla `public.boletas_envios` con validación de 8 dígitos para `dni`, columna opcional `credibilidad` (`0`–`100`) e índices.
   - El bucket `boletas` (público por defecto, máximo 10 MB, JPG/PNG/WebP).
   - Políticas básicas de lectura/inserción/actualización para `boletas_envios` y `storage.objects`.

> Si configuras `SUPABASE_SERVICE_ROLE_KEY` en el servidor, puedes endurecer o eliminar las políticas `anon` después de probar.

## 2. Variables de entorno

Copia `.env.example` a `.env.local` y completa tus claves:

```bash
cp .env.example .env.local
```

```env
SUPABASE_URL=https://tu-proyecto.supabase.co
SUPABASE_ANON_KEY=tu_anon_key_aqui
SUPABASE_SERVICE_ROLE_KEY=

SUPABASE_BUCKET=boletas
USE_DATE_FOLDER=true

OCR_PROVIDER=gemini
OCR_API_KEY=tu_api_key_de_gemini_o_openai
OCR_MODEL=
```

- `OCR_PROVIDER`: acepta `gemini` (default: `gemini-3.5-flash-lite`) u `openai` (default: `gpt-4o-mini`).
- `USE_DATE_FOLDER`: si es `true`, guarda en `YYYY-MM-DD/{DNI}_{NOMBRE_PRINCIPAL}.{ext}`. Si es `false`, guarda en la raíz del bucket.
- Si no se detecta o no se ingresa nombre, usa `{DNI}_SIN_NOMBRE.{ext}`. Si ya existe un archivo con el mismo nombre, añade un sufijo corto hexadecimal automáticamente.

## 3. Arranque local

Requiere **Node.js 18+** (recomendado 20 LTS).

```bash
npm install
npm run dev
```

Abre `http://localhost:3000`.

### Probar desde el celular
La cámara (`capture="environment"`) funciona directo en móviles usando **HTTPS** (por ejemplo desplegando en Vercel o usando un túnel como Cloudflare Tunnel / ngrok hacia `http://localhost:3000`). También incluye el botón **"Elegir imagen de la galería"** para pruebas desde escritorio.

## Estructura

- `src/app/page.tsx` – Página principal minimalista.
- `src/components/ReceiptScanner.tsx` – Navegación entre **Individual**, **Carga masiva** y **Boletas**.
- `src/components/BulkUploader.tsx` – Subida múltiple con OCR automático en lotes, barra de progreso y corrección inline.
- `src/components/BoletasList.tsx` – Lista de boletas subidas con filtro, `%` de credibilidad y edición manual inline de DNI y nombre.
- `src/components/CropSelector.tsx` – Recuadro rojo interactivo táctil (respaldo manual).
- `src/components/ConfirmForm.tsx` – Vista previa, `%` de credibilidad, edición de DNI/nombre y botón **Confirmar y guardar**.
- `src/app/api/ocr/route.ts` – Endpoint server-side que ubica y lee `DATOS DEL DESTINATARIO` devolviendo `dni`, `nombre_principal`, `box` y `credibilidad`.
- `src/app/api/save/route.ts` – Endpoint server-side que sube la foto completa (sin colisiones) e inserta el registro en `boletas_envios`.
- `src/app/api/boletas/route.ts` y `src/app/api/boletas/[id]/route.ts` – Listado y edición manual de boletas en Supabase.
- `supabase/schema.sql` – SQL exacto para tabla y bucket.
