import apiClient from "../lib/apiClient";

/* =========================
   Auth
========================= */

export const loginApi = (credentials) =>
  apiClient.post("/auth/login", credentials);

export const signupApi = (data) =>
  apiClient.post("/auth/signup", data);

export const googleAuthApi = (payload) =>
  apiClient.post("/auth/google-auth", payload);

export const verifyEmailApi = (token) =>
  apiClient.get(`/auth/verify/${token}`);

export const forgotPasswordApi = (data) =>
  apiClient.post("/auth/forgot-password", data);

export const changePasswordApi = (data) =>
  apiClient.post("/auth/change-password", data);

export const resetPasswordApi = (data) =>
  apiClient.post("/auth/reset-password", data);

export const resendVerificationApi = (email) =>
  apiClient.post("/auth/resend-verification", { email });

// __isAuthRefresh marks this so apiClient's own 401 handling never tries to intercept or
// retry it (that would recurse): it reads the httpOnly refresh cookie, never the access token.
export const logoutApi = () => apiClient.post("/auth/logout", {}, { __isAuthRefresh: true });

/* =========================
   Admin / Instructor
========================= */

export const registerStudentApi = (data) =>
  apiClient.post("/auth/register-student", data);

export const fetchUsersApi = () =>
  apiClient.get("/auth/users");

export const changeUserRoleApi = (data) =>
  apiClient.put("/auth/change-role", data);

export const deleteUserApi = (userId) =>
  apiClient.delete(`/auth/users/${userId}`);

export const setLanguageApi = (language) =>
  apiClient.put("/auth/me/language", { language });
