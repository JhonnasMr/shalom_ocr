"use client";

import React, { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "boletas_pwa_install_dismissed";

export default function PwaRegistrar() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [showIosHint, setShowIosHint] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Detecta si ya está instalada como app standalone
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) {
      setIsInstalled(true);
      return;
    }

    try {
      if (window.localStorage.getItem(DISMISS_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      // Ignora si el almacenamiento no está disponible
    }

    // Registra el Service Worker para habilitar instalación y caché de iconos
    if ("serviceWorker" in navigator) {
      const registerSw = () => {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
      };
      if (document.readyState === "complete") {
        registerSw();
      } else {
        window.addEventListener("load", registerSw, { once: true });
      }
    }

    // Prompt nativo en Android Chrome / Edge / Brave
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      setShowIosHint(false);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);

    // Guía compacta para iOS Safari (no soporta beforeinstallprompt)
    const ua = window.navigator.userAgent;
    const isIos = /iphone|ipad|ipod/i.test(ua);
    const isSafari = /safari/i.test(ua) && !/crios|fxios|edgios|opios/i.test(ua);
    if (isIos && isSafari) {
      setShowIosHint(true);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === "accepted") {
      setIsInstalled(true);
    }
    setDeferredPrompt(null);
  };

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Ignora error de storage
    }
  };

  if (isInstalled || dismissed || (!deferredPrompt && !showIosHint)) {
    return null;
  }

  return (
    <div className="mb-3 flex items-center gap-3 rounded-2xl border border-red-200 bg-white px-3 py-2.5 shadow-sm">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/icons/icon-192.png"
        alt="Icono Registro de Boletas"
        className="h-10 w-10 shrink-0 rounded-xl shadow-sm"
      />

      <div className="min-w-0 flex-1 text-left">
        <p className="text-xs font-bold text-slate-900">Instalar en tu teléfono</p>
        {deferredPrompt ? (
          <p className="truncate text-[11px] text-slate-500">
            Acceso rápido como app desde tu inicio.
          </p>
        ) : (
          <p className="text-[11px] leading-snug text-slate-500">
            Toca <strong className="text-slate-700">Compartir</strong> y luego{" "}
            <strong className="text-slate-700">Agregar a inicio</strong>.
          </p>
        )}
      </div>

      {deferredPrompt && (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="shrink-0 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-red-700 active:scale-[0.98]"
        >
          Instalar
        </button>
      )}

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Cerrar aviso de instalación"
        className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-4 w-4"
          aria-hidden="true"
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}
