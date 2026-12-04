import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type LoginUser = {
  id: string;
  email: string;
  fullName: string;
  phone?: string | null;
  roles?: string[];
  status: string;
  emailVerified: boolean;
};

export type LoginState = {
  user: LoginUser | null;
  accessToken: string;
  refreshToken: string;
  role: string;
  startDate: string | null;
  isAuthenticated: boolean;
  isHydrated: boolean;
};

type LoginPayload = {
  user: LoginUser;
  accessToken: string;
  refreshToken?: string;
};

type SessionTokensPayload = {
  accessToken: string;
  refreshToken?: string;
};

const initialState: LoginState = {
  user: null,
  accessToken: "",
  refreshToken: "",
  role: "",
  startDate: null,
  isAuthenticated: false,
  isHydrated: false,
};

export const loginSlice = createSlice({
  name: "login",
  initialState,
  reducers: {
    login: (state, action: PayloadAction<LoginPayload>) => {
      const isSameUser = state.user?.id === action.payload.user.id;
      state.user = action.payload.user;
      state.accessToken = action.payload.accessToken;
      if (action.payload.refreshToken !== undefined) {
        state.refreshToken = action.payload.refreshToken;
      } else if (!isSameUser) {
        state.refreshToken = "";
      }
      state.role = action.payload.user.roles?.[0] ?? "PATIENT";
      state.startDate = new Date().toISOString();
      state.isAuthenticated = true;
      state.isHydrated = true;
    },
    updateUser: (state, action: PayloadAction<LoginUser>) => {
      state.user = action.payload;
      state.role = action.payload.roles?.[0] ?? state.role ?? "PATIENT";
      state.isAuthenticated = Boolean(state.accessToken);
      state.isHydrated = true;
    },
    updateAccessToken: (state, action: PayloadAction<string>) => {
      state.accessToken = action.payload;
      state.isAuthenticated = Boolean(state.user && action.payload);
    },
    updateSessionTokens: (
      state,
      action: PayloadAction<SessionTokensPayload>,
    ) => {
      state.accessToken = action.payload.accessToken;
      if (action.payload.refreshToken) {
        state.refreshToken = action.payload.refreshToken;
      }
      state.isAuthenticated = Boolean(state.user && action.payload.accessToken);
    },
    finishHydration: (state) => {
      state.isHydrated = true;
    },
    logout: () => {
      return {
        ...initialState,
        isHydrated: true,
      };
    },
  },
});

export const {
  login,
  logout,
  updateUser,
  updateAccessToken,
  updateSessionTokens,
  finishHydration,
} = loginSlice.actions;

export default loginSlice.reducer;
