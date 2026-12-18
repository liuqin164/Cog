export const WRITE_TOKEN_KEY = 'observatory-write-token';
export function readWriteToken() {
  let token = localStorage.getItem(WRITE_TOKEN_KEY) || '';
  const legacy = sessionStorage.getItem(WRITE_TOKEN_KEY) || '';
  if (!token && legacy) {
    token = legacy;
    localStorage.setItem(WRITE_TOKEN_KEY, token);
  }
  if (legacy) sessionStorage.removeItem(WRITE_TOKEN_KEY);
  return token;
}
export function saveWriteToken(token) {
  if (token) localStorage.setItem(WRITE_TOKEN_KEY, token);
  else localStorage.removeItem(WRITE_TOKEN_KEY);
  sessionStorage.removeItem(WRITE_TOKEN_KEY);
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('observatory-token', { detail: token }));
}
export function clearWriteToken() {
  saveWriteToken('');
}
export function rejectWriteToken(response) {
  if (response.status !== 401 && response.status !== 403) return false;
  clearWriteToken();
  return true;
}
