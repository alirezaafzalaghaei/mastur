export function isSecureContextAvailable(): boolean {
  if (typeof window === 'undefined') return true;
  return window.isSecureContext !== false;
}
