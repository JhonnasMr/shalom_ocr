"use client";

import React, { useRef, useState } from "react";
import { CropBox, DEFAULT_CROP_BOX } from "@/lib/image";

interface CropSelectorProps {
  imageUrl: string;
  cropBox: CropBox;
  onChange: (box: CropBox) => void;
  disabled?: boolean;
}

type DragMode = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | null;

const MIN_W = 0.2;
const MIN_H = 0.06;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export default function CropSelector({
  imageUrl,
  cropBox,
  onChange,
  disabled = false,
}: CropSelectorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>(null);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    box: CropBox;
  } | null>(null);

  const startDrag = (mode: DragMode) => (e: React.PointerEvent<HTMLElement>) => {
    if (disabled || !mode) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragMode(mode);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      box: { ...cropBox },
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragMode || !dragStartRef.current || !containerRef.current) return;
    e.preventDefault();
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dx = (e.clientX - dragStartRef.current.clientX) / rect.width;
    const dy = (e.clientY - dragStartRef.current.clientY) / rect.height;
    const start = dragStartRef.current.box;

    let { x, y, w, h } = start;

    if (dragMode === "move") {
      x = clamp(start.x + dx, 0, 1 - start.w);
      y = clamp(start.y + dy, 0, 1 - start.h);
    } else {
      let left = start.x;
      let right = start.x + start.w;
      let top = start.y;
      let bottom = start.y + start.h;

      if (dragMode === "nw" || dragMode === "sw") {
        left = clamp(start.x + dx, 0, right - MIN_W);
      }
      if (dragMode === "ne" || dragMode === "se") {
        right = clamp(start.x + start.w + dx, left + MIN_W, 1);
      }
      if (dragMode === "nw" || dragMode === "ne" || dragMode === "n") {
        top = clamp(start.y + dy, 0, bottom - MIN_H);
      }
      if (dragMode === "sw" || dragMode === "se" || dragMode === "s") {
        bottom = clamp(start.y + start.h + dy, top + MIN_H, 1);
      }

      x = left;
      y = top;
      w = right - left;
      h = bottom - top;
    }

    onChange({ x, y, w, h });
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragMode) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignora si el puntero ya fue liberado
    }
    setDragMode(null);
    dragStartRef.current = null;
  };

  const boxStyle: React.CSSProperties = {
    left: `${cropBox.x * 100}%`,
    top: `${cropBox.y * 100}%`,
    width: `${cropBox.w * 100}%`,
    height: `${cropBox.h * 100}%`,
    boxShadow: "0 0 0 9999px rgba(15, 23, 42, 0.52)",
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-600">
        <span className="font-medium">
          Ajusta el cuadro rojo sobre{" "}
          <strong className="text-red-600">DATOS DEL DESTINATARIO</strong>
        </span>
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_CROP_BOX })}
          disabled={disabled}
          className="rounded-md px-2 py-1 font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 disabled:opacity-50"
        >
          Restablecer
        </button>
      </div>

      <div className="flex justify-center rounded-2xl bg-slate-900 p-2">
        <div
          ref={containerRef}
          className="relative inline-block max-h-[60vh] overflow-hidden rounded-xl select-none touch-none"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl}
            alt="Boleta capturada"
            draggable={false}
            className="block max-h-[60vh] w-auto max-w-full object-contain pointer-events-none"
          />

          {/* Recuadro interactivo */}
          <div
            style={boxStyle}
            onPointerDown={startDrag("move")}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={`absolute border-[3px] border-red-500 rounded-md cursor-move touch-none ${
              disabled ? "opacity-60 pointer-events-none" : ""
            }`}
          >
            {/* Etiqueta flotante */}
            <div className="pointer-events-none absolute -top-6 left-0 whitespace-nowrap rounded-t-md bg-red-600 px-2 py-0.5 text-[10px] font-bold tracking-wide text-white shadow">
              DATOS DEL DESTINATARIO
            </div>

            {/* Bordes superior e inferior arrastrables para móvil */}
            <div
              onPointerDown={startDrag("n")}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -top-2 left-6 right-6 h-4 cursor-ns-resize touch-none"
            />
            <div
              onPointerDown={startDrag("s")}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -bottom-2 left-6 right-6 h-4 cursor-ns-resize touch-none"
            />

            {/* Esquinas grandes para ajustar con el dedo */}
            <div
              onPointerDown={startDrag("nw")}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -left-2.5 -top-2.5 h-6 w-6 cursor-nwse-resize rounded-full border-2 border-white bg-red-600 shadow touch-none"
            />
            <div
              onPointerDown={startDrag("ne")}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -right-2.5 -top-2.5 h-6 w-6 cursor-nesw-resize rounded-full border-2 border-white bg-red-600 shadow touch-none"
            />
            <div
              onPointerDown={startDrag("sw")}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -left-2.5 -bottom-2.5 h-6 w-6 cursor-nesw-resize rounded-full border-2 border-white bg-red-600 shadow touch-none"
            />
            <div
              onPointerDown={startDrag("se")}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -right-2.5 -bottom-2.5 h-6 w-6 cursor-nwse-resize rounded-full border-2 border-white bg-red-600 shadow touch-none"
            />
          </div>
        </div>
      </div>

      <p className="text-center text-xs text-slate-500">
        Arrastra el cuadro para moverlo o las esquinas rojas para redimensionarlo.
      </p>
    </div>
  );
}
