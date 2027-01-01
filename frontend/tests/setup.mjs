// Test preload: every browser module expects index.php to inject
// window.MASTUR_CONFIG (including storagePrefix) before the app starts.
if (typeof globalThis.window === 'undefined') {
  Object.defineProperty(globalThis, 'window', {
    value: {
      MASTUR_CONFIG: { storagePrefix: 'mastur:/:' },
      dispatchEvent: () => true,
    },
    configurable: true,
  });
}
