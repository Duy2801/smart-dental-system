import type { LoginState } from "@/providers/loginSlice";

export const PATIENT_AUTH_STORAGE_KEY = "patient_auth";
const ACCESS_TOKEN_KEY = "access_token";
const REFRESH_TOKEN_KEY = "refresh_token";
const LEGACY_REFRESH_TOKEN_KEY = "refreshToken";
const USER_INFO_KEY = "user_info";
const ROLE_KEY = "role";

export type StoredPatientSession = {
  accessToken: string;
  refreshToken?: string;
  role: string;
  startDate: string | null;
  user: NonNullable<LoginState["user"]>;
};

const isBrowser = () => typeof window !== "undefined";

const isStoredPatientSession = (
  value: StoredPatientSession | null,
): value is StoredPatientSession =>
  Boolean(value?.accessToken && value?.user && value?.role);

export function getStoredAccessToken(): string | null {
  if (!isBrowser()) return null;
  return (
    window.localStorage.getItem(ACCESS_TOKEN_KEY) ||
    loadPatientSession()?.accessToken ||
    null
  );
}

export function getStoredRefreshToken(): string | null {
  if (!isBrowser()) return null;
  const direct =
    window.localStorage.getItem(REFRESH_TOKEN_KEY) ||
    window.localStorage.getItem(LEGACY_REFRESH_TOKEN_KEY);
  if (direct) return direct;

  const rawSession = window.localStorage.getItem(PATIENT_AUTH_STORAGE_KEY);
  if (!rawSession) return null;
  try {
    const parsed = JSON.parse(rawSession) as Partial<StoredPatientSession>;
    return typeof parsed?.refreshToken === "string" && parsed.refreshToken
      ? parsed.refreshToken
      : null;
  } catch {
    return null;
  }
}

export function saveRefreshedTokens(
  accessToken: string,
  refreshToken?: string,
) {
  if (!isBrowser() || !accessToken) return;

  window.localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  if (refreshToken) {
    window.localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  }

  const rawSession = window.localStorage.getItem(PATIENT_AUTH_STORAGE_KEY);
  if (!rawSession) return;
  try {
    const parsed = JSON.parse(rawSession) as StoredPatientSession;
    if (parsed && typeof parsed === "object") {
      const nextSession: StoredPatientSession = {
        ...parsed,
        accessToken,
        refreshToken: refreshToken || parsed.refreshToken,
      };
      window.localStorage.setItem(
        PATIENT_AUTH_STORAGE_KEY,
        JSON.stringify(nextSession),
      );
    }
  } catch {
    // Ignore malformed persisted session; Redux subscriber will rewrite it.
  }
}

export function savePatientSession(state: LoginState) {
  if (!isBrowser()) return;

  if (!state.accessToken || !state.user || !state.isAuthenticated) {
    return;
  }

  const refreshToken = state.refreshToken || undefined;
  const session: StoredPatientSession = {
    accessToken: state.accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    role: state.role || state.user.roles?.[0] || "PATIENT",
    startDate: state.startDate,
    user: state.user,
  };

  window.localStorage.setItem(
    PATIENT_AUTH_STORAGE_KEY,
    JSON.stringify(session),
  );
  window.localStorage.setItem(ACCESS_TOKEN_KEY, session.accessToken);
  if (refreshToken) {
    window.localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  } else {
    window.localStorage.removeItem(REFRESH_TOKEN_KEY);
    window.localStorage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
  }
  window.localStorage.setItem(USER_INFO_KEY, JSON.stringify(session.user));
  window.localStorage.setItem(ROLE_KEY, session.role);
}

export function loadPatientSession() {
  if (!isBrowser()) return null;

  const storedRefresh =
    window.localStorage.getItem(REFRESH_TOKEN_KEY) ||
    window.localStorage.getItem(LEGACY_REFRESH_TOKEN_KEY) ||
    undefined;

  const rawSession = window.localStorage.getItem(PATIENT_AUTH_STORAGE_KEY);
  if (rawSession) {
    try {
      const session = JSON.parse(rawSession) as StoredPatientSession;
      if (isStoredPatientSession(session)) {
        const refreshToken = session.refreshToken || storedRefresh;
        return refreshToken ? { ...session, refreshToken } : session;
      }
    } catch {
      window.localStorage.removeItem(PATIENT_AUTH_STORAGE_KEY);
    }
  }

  const accessToken = window.localStorage.getItem(ACCESS_TOKEN_KEY);
  const rawUser = window.localStorage.getItem(USER_INFO_KEY);
  const role = window.localStorage.getItem(ROLE_KEY) || "PATIENT";

  if (!accessToken || !rawUser) return null;

  try {
    const user = JSON.parse(rawUser) as StoredPatientSession["user"];
    const session: StoredPatientSession = {
      accessToken,
      ...(storedRefresh ? { refreshToken: storedRefresh } : {}),
      role,
      startDate: null,
      user,
    };
    return isStoredPatientSession(session) ? session : null;
  } catch {
    return null;
  }
}

export function clearPatientSession() {
  if (!isBrowser()) return;

  [
    PATIENT_AUTH_STORAGE_KEY,
    ACCESS_TOKEN_KEY,
    LEGACY_REFRESH_TOKEN_KEY,
    REFRESH_TOKEN_KEY,
    USER_INFO_KEY,
    ROLE_KEY,
  ].forEach((key) => {
    window.localStorage.removeItem(key);
    window.sessionStorage.removeItem(key);
  });
}
