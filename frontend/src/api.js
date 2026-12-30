import axios from 'axios';
import { isSessionExpired } from './lib/sessionExpiry';

export const TOKEN_KEY = 'neo_mis_auth_token_v1';

// Default to the relative path /api, i.e. "same origin as this page". In
// development Vite's proxy forwards /api to the Flask backend; in production
// nginx or IIS does the same. That keeps the backend's host and port out of
// the bundle entirely and keeps CORS out of the picture, so the app can't
// break because a port moved or because CORS_ORIGINS went stale.
//
// Set VITE_API_BASE_URL only for a deployment where the API genuinely lives
// on another origin (and is configured to allow this one).
const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Interceptor for an expired/invalid session. The token is dropped here so a
// stale session can't keep firing doomed requests; AuthContext listens for
// the event below and swaps the UI back to the login screen (a hard
// window.location redirect would throw away React state mid-flight).
//
// The test is lib/sessionExpiry.js's marker check, NOT the 401 status alone
// -- see that file for why a wrong confirmation password must not end the
// session.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (isSessionExpired(error)) {
      localStorage.removeItem(TOKEN_KEY);
      window.dispatchEvent(new Event('neo:unauthorized'));
    }
    return Promise.reject(error);
  },
);

// The Flask backend reports errors as { detail: "message" } or
// { detail: ["msg", "msg"] } -- see docs/API_CONTRACT.md.
export function errorMessage(error, fallback = 'Something went wrong.') {
  const detail = error?.response?.data?.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail
      .map((d) => (typeof d === 'string' ? d : d?.msg || JSON.stringify(d)))
      .join('; ');
  }
  if (error?.message === 'Network Error' || error?.code === 'ERR_NETWORK') {
    return 'Could not reach the API. The backend may not be running — start it with '
      + '`flask --app app.main run --port 8000` in the backend folder, then retry.';
  }
  return error?.message || fallback;
}

export default api;
