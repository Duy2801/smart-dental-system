import axios, {
  AxiosError,
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios";
import { logout, updateSessionTokens } from "@/providers";
import {
  clearPatientSession,
  getStoredAccessToken,
  getStoredRefreshToken,
  saveRefreshedTokens,
} from "@/features/auth/session-storage";
import type { LoginUser } from "@/providers/loginSlice";
import store from "@/providers/store";

export interface ApiResponse<T = unknown> {
  status: boolean;
  statusCode: number;
  data: T;
  message?: string;
  meta?: unknown;
}

export interface CustomAxiosInstance extends Omit<
  AxiosInstance,
  "get" | "post" | "put" | "patch" | "delete"
> {
  <T = unknown, R = ApiResponse<T>, D = unknown>(
    config: AxiosRequestConfig<D>,
  ): Promise<R>;
  <T = unknown, R = ApiResponse<T>, D = unknown>(
    url: string,
    config?: AxiosRequestConfig<D>,
  ): Promise<R>;

  get<T = unknown, R = ApiResponse<T>, D = unknown>(
    url: string,
    config?: AxiosRequestConfig<D>,
  ): Promise<R>;
  post<T = unknown, R = ApiResponse<T>, D = unknown>(
    url: string,
    data?: D,
    config?: AxiosRequestConfig<D>,
  ): Promise<R>;
  put<T = unknown, R = ApiResponse<T>, D = unknown>(
    url: string,
    data?: D,
    config?: AxiosRequestConfig<D>,
  ): Promise<R>;
  patch<T = unknown, R = ApiResponse<T>, D = unknown>(
    url: string,
    data?: D,
    config?: AxiosRequestConfig<D>,
  ): Promise<R>;
  delete<T = unknown, R = ApiResponse<T>, D = unknown>(
    url: string,
    config?: AxiosRequestConfig<D>,
  ): Promise<R>;
}

const removeCookie = (name: string) => {
  if (typeof document === "undefined") return;
  const expires = "expires=Thu, 01 Jan 1970 00:00:00 GMT";
  const paths = ["/", "/api/v1", "/api/v1/auth"];
  paths.forEach((path) => {
    document.cookie = `${name}=; path=${path}; ${expires}`;
    document.cookie = `${name}=; path=${path}; ${expires}; domain=${window.location.hostname}`;
  });
};

const getAccessToken = () => store.getState().login.accessToken;

const clearAuthState = () => {
  const authKeys = [
    "access_token",
    "refreshToken",
    "refresh_token",
    "role",
    "session",
    "user_info",
    "patient_auth",
  ];
  authKeys.forEach(removeCookie);
  if (typeof window !== "undefined") {
    authKeys.forEach((key) => {
      window.localStorage.removeItem(key);
      window.sessionStorage.removeItem(key);
    });
    clearPatientSession();
  }
  store.dispatch(logout());
};

// Chỉ những trang bắt buộc đăng nhập mới bị đẩy sang /login khi phiên hết hạn.
// Trang công khai (home, dịch vụ, bác sĩ, ưu đãi...) chỉ xoá phiên và hiển thị
// như khách — tránh việc vừa mở /home đã bị văng sang trang đăng nhập do token
// cũ trong localStorage hết hạn và refresh cookie không còn hợp lệ.
const PROTECTED_PATH_PREFIXES = [
  "/profile",
  "/payment",
  "/records",
  "/notification",
  "/consultation",
];

const isProtectedPath = (pathname: string) =>
  PROTECTED_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );

const redirectToLogin = () => {
  if (
    typeof window === "undefined" ||
    !isProtectedPath(window.location.pathname)
  ) {
    return;
  }
  const redirect = `${window.location.pathname}${window.location.search}`;
  window.location.href = `/login?redirect=${encodeURIComponent(redirect)}`;
};

/** Server từ chối phiên (refresh token hết hạn / bị thu hồi), khác với lỗi mạng tạm thời */
export const isSessionRejected = (error: unknown) => {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  return status === 401 || status === 403;
};

const API_ORIGIN =(process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");

const apiClient = axios.create({
  baseURL: `${API_ORIGIN}/api/v1`,
  timeout: 30000,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
}) as CustomAxiosInstance;

let summaryViewSupported: boolean | undefined;

function isUnsupportedSummaryViewError(error: unknown) {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) {
    return false;
  }

  const message = (error.response.data as { message?: unknown } | undefined)
    ?.message;
  const messages = Array.isArray(message) ? message : [message];
  return messages.some((item) => item === "property view should not exist");
}

export async function getWithSummaryFallback<T>(
  url: string,
  config: AxiosRequestConfig = {},
): Promise<ApiResponse<T>> {
  const params = { ...(config.params ?? {}) } as Record<string, unknown>;

  if (summaryViewSupported === false) {
    return apiClient.get<T>(url, { ...config, params });
  }

  try {
    const response = await apiClient.get<T>(url, {
      ...config,
      params: { ...params, view: "summary" },
    });
    summaryViewSupported = true;
    return response;
  } catch (error) {
    if (!isUnsupportedSummaryViewError(error)) throw error;

    summaryViewSupported = false;
    return apiClient.get<T>(url, { ...config, params });
  }
}

export type RefreshedSessionPayload = {
  accessToken: string;
  refreshToken?: string;
  user?: LoginUser;
};

const NON_REFRESHABLE_AUTH_PATHS = [
  "/auth/login",
  "/auth/google",
  "/auth/register",
  "/auth/verify-otp",
  "/auth/resend-otp",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/refresh",
  "/auth/logout",
];

function isNonRefreshableAuthEndpoint(url?: string) {
  if (!url) return false;
  return NON_REFRESHABLE_AUTH_PATHS.some((path) => url.includes(path));
}

let inFlightRefreshPromise: Promise<ApiResponse<RefreshedSessionPayload>> | null =
  null;

/**
 * Single-flight refresh dùng chung cho axios interceptor, AuthHydrator,
 * SocketProvider và useBookingAuthGuard. Luôn gửi kèm cả httpOnly cookie
 * (`withCredentials: true`) lẫn `Authorization: Bearer <refreshToken>` (nếu có)
 * để không bị đăng xuất oan khi trình duyệt chặn cookie cross-site trên production.
 */
export function refreshPatientSession(): Promise<
  ApiResponse<RefreshedSessionPayload>
> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  const refreshToken =
    getStoredRefreshToken() || store.getState().login.refreshToken || "";

  inFlightRefreshPromise = axios
    .post<ApiResponse<RefreshedSessionPayload>>(
      `${API_ORIGIN}/api/v1/auth/refresh`,
      {},
      {
        withCredentials: true,
        timeout: 15000,
        headers: refreshToken
          ? { Authorization: `Bearer ${refreshToken}` }
          : undefined,
      },
    )
    .then((response) => {
      const payload = response.data?.data;
      if (!payload?.accessToken) {
        throw new Error("Missing access token in refresh response");
      }

      const nextRefreshToken = payload.refreshToken || refreshToken || undefined;
      saveRefreshedTokens(payload.accessToken, nextRefreshToken);
      store.dispatch(
        updateSessionTokens({
          accessToken: payload.accessToken,
          refreshToken: nextRefreshToken,
        }),
      );
      return response.data;
    })
    .finally(() => {
      inFlightRefreshPromise = null;
    });

  return inFlightRefreshPromise;
}

apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = getAccessToken() || getStoredAccessToken();
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  },
  (error: AxiosError) => Promise.reject(error),
);

apiClient.interceptors.response.use(
  (response: AxiosResponse) => response.data,
  async (error: AxiosError) => {
    if (!error.response) {
      console.warn("Network Error: Khong the ket noi toi server.");
      return Promise.reject(error);
    }

    const { status } = error.response;
    const unsupportedSummaryView = isUnsupportedSummaryViewError(error);

    if (status !== 401) {
      if (unsupportedSummaryView) {
        // A rolling deployment may briefly have the new frontend talking to
        // the previous backend. The request helper retries without `view`.
      } else if (status === 403)
        console.warn("Forbidden: Ban khong co quyen truy cap.");
      else if (status === 404)
        console.warn("Not Found: Khong tim thay tai nguyen.");
      else if (status === 500)
        console.warn("Server Error: Co loi tu phia may chu.");
      else console.warn("API Error:", error.message);

      return Promise.reject(error);
    }

    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _retry?: boolean;
      _retriedFromStorage?: boolean;
    };

    if (
      typeof window === "undefined" ||
      isNonRefreshableAuthEndpoint(originalRequest?.url)
    ) {
      return Promise.reject(error);
    }

    // Khách chưa đăng nhập vẫn được xem trang công khai: chỉ đá về trang
    // đăng nhập khi người dùng đã có phiên và phiên đó hết hạn.
    const hadSession = Boolean(
      getAccessToken() || getStoredAccessToken() || getStoredRefreshToken(),
    );

    if (!hadSession) {
      return Promise.reject(error);
    }

    // Nếu tab khác hoặc socket vừa refresh thành công token mới hơn token vừa bị 401,
    // thử gửi lại ngay với token mới đó trước khi gọi /auth/refresh.
    const rawAuthHeader = String(originalRequest.headers?.Authorization ?? "");
    const failedToken = rawAuthHeader.startsWith("Bearer ")
      ? rawAuthHeader.slice(7)
      : "";
    const latestToken = getStoredAccessToken() || getAccessToken();
    if (
      !originalRequest._retriedFromStorage &&
      latestToken &&
      failedToken &&
      latestToken !== failedToken
    ) {
      originalRequest._retriedFromStorage = true;
      if (latestToken !== getAccessToken()) {
        store.dispatch(
          updateSessionTokens({
            accessToken: latestToken,
            refreshToken: getStoredRefreshToken() || undefined,
          }),
        );
      }
      originalRequest.headers.Authorization = `Bearer ${latestToken}`;
      return apiClient(originalRequest);
    }

    if (originalRequest._retry) {
      clearAuthState();
      redirectToLogin();
      return Promise.reject(error);
    }

    originalRequest._retry = true;

    try {
      const refreshed = await refreshPatientSession();
      originalRequest.headers.Authorization = `Bearer ${refreshed.data.accessToken}`;
      return apiClient(originalRequest);
    } catch (refreshError) {
      // Lỗi mạng / timeout / server đang khởi động lại / Redis 503: giữ phiên, lần gọi sau thử lại.
      // Chỉ đăng xuất khi server thật sự từ chối refresh token (401/403).
      if (isSessionRejected(refreshError)) {
        clearAuthState();
        redirectToLogin();
      }
      return Promise.reject(refreshError);
    }
  },
);

export default apiClient;
