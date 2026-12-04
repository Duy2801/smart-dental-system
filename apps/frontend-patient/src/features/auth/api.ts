import apiClient, {
  refreshPatientSession,
  type ApiResponse,
} from "@/lib/axios";

export type AuthUser = {
  id: string;
  email: string;
  fullName: string;
  phone?: string | null;
  roles?: string[];
  status: string;
  emailVerified: boolean;
  createdAt?: string;
  updatedAt?: string;
  patientProfile?: {
    id: string;
    patientCode: string;
    dateOfBirth?: string | null;
    gender?: "MALE" | "FEMALE" | "OTHER" | "UNKNOWN";
    address?: string | null;
    emergencyContactName?: string | null;
    emergencyContactPhone?: string | null;
    medicalHistory?: string | null;
  } | null;
  lastAppointment?: {
    id: string;
    scheduledAt: string;
    status: string;
    serviceName: string;
    doctorName: string;
  } | null;
};

export type AuthSession = {
  user: AuthUser;
  accessToken: string;
  refreshToken?: string;
  message?: string;
};

export type RefreshSession = {
  accessToken: string;
  refreshToken?: string;
  user?: AuthUser;
};

export type LoginBody = {
  email: string;
  password: string;
};

export type RegisterBody = {
  fullName: string;
  email: string;
  phone?: string;
  password: string;
};

export type VerifyOtpBody = {
  email: string;
  otp: string;
};

export const apiLogin = (body: LoginBody) =>
  apiClient.post<AuthSession>("/auth/login", body);

export const apiRefresh = (): Promise<ApiResponse<RefreshSession>> =>
  refreshPatientSession() as Promise<ApiResponse<RefreshSession>>;

export const apiMe = () => apiClient.get<AuthUser>("/auth/me");

export const apiLogout = (accessToken?: string) =>
  apiClient.post<{ message: string }>(
    "/auth/logout",
    undefined,
    accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
  );

export const apiRegister = (body: RegisterBody) =>
  apiClient.post<{ message: string }>("/auth/register", body);

export const apiVerifyOtp = (body: VerifyOtpBody) =>
  apiClient.post<AuthSession>("/auth/verify-otp", body);

export const apiResendOtp = (email: string) =>
  apiClient.post<{ message: string }>("/auth/resend-otp", { email });

export const apiLoginWithGoogle = (idToken: string) =>
  apiClient.post<AuthSession>("/auth/google", { idToken, token: idToken });
