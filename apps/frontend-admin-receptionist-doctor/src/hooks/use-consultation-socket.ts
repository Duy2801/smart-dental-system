"use client";

import { useEffect, useRef } from "react";
import { io } from "socket.io-client";
import apiClient from "@/src/lib/api/client";

export type ConsultationSocketPayload = {
  id?: string;
  status?:
    | "PENDING_PAYMENT"
    | "SCHEDULED"
    | "IN_PROGRESS"
    | "COMPLETED"
    | "CANCELLED"
    | "EXPIRED"
    | "DOCTOR_MISSED";
  meetingUrl?: string | null;
  scheduledAt?: string;
  notes?: string | null;
  invoiceId?: string;
};

function getCookie(name: string) {
  if (typeof document === "undefined") return undefined;
  const raw = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function getSocketUrl() {
  const raw =
    process.env.NEXT_PUBLIC_SOCKET_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "http://localhost:3000";
  return raw.replace(/\/api\/v1\/?$/, "");
}

export function useConsultationSocket(
  onUpdate: (payload: ConsultationSocketPayload) => void,
  enabled = true,
) {
  const onUpdateRef = useRef(onUpdate);

  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  useEffect(() => {
    if (!enabled || !getCookie("access_token")) return;

    const instance = io(getSocketUrl(), {
      auth: (cb) => cb({ token: getCookie("access_token") }),
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 10000,
    });

    let authRetrying = false;
    let disposed = false;

    const handleAuthError = () => {
      if (authRetrying || disposed) return;
      authRetrying = true;
      const previousToken = getCookie("access_token");
      void apiClient
        .get("/auth/me")
        .then(() => {
          if (!disposed && getCookie("access_token") !== previousToken) {
            instance.disconnect();
            instance.connect();
          }
        })
        .catch(() => {})
        .finally(() => {
          authRetrying = false;
        });
    };

    const handleConsultationUpdated = (payload?: ConsultationSocketPayload) => {
      onUpdateRef.current(payload ?? {});
    };

    instance.on("support:auth_error", handleAuthError);
    instance.on("consultation_updated", handleConsultationUpdated);

    return () => {
      disposed = true;
      instance.removeAllListeners();
      instance.disconnect();
    };
  }, [enabled]);
}
