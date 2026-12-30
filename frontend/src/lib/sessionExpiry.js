/*
 * sessionExpiry.js
 * -----------------------------------------------------------------------
 * Decides whether a failed request means "your session is over" or just
 * "that request failed".
 *
 * Not every 401 is a dead session. Some endpoints answer 401 for a reason of
 * their own -- giving the wrong current password when changing it, say.
 * Treating those as an expired session would log the user out over a typo
 * and throw away whatever they were doing.
 *
 * So the test is the backend's explicit marker, not the status code. Only
 * the `token_required` decorator sets it (app/api/auth.py), and it is the
 * only thing that can judge the session; a 401 raised inside a route is left
 * for the calling screen to render as an error.
 *
 * Pure and dependency-free so it can be reasoned about outside a browser --
 * api.js itself cannot be, because it reads Vite's import.meta.env at load.
 * -----------------------------------------------------------------------
 */

export const INVALID_TOKEN_CODE = 'invalid_token';
export const MUST_CHANGE_PASSWORD_CODE = 'must_change_password';

/** @param error an axios error; tolerates network failures with no response. */
export function isSessionExpired(error) {
  const response = error?.response;
  if (!response || response.status !== 401) return false;
  return response.data?.code === INVALID_TOKEN_CODE;
}
