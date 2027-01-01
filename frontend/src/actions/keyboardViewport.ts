export function setupKeyboardViewport(): () => void {
  if (typeof window === 'undefined' || !window.visualViewport) {
    return () => {};
  }
  const vv = window.visualViewport;
  const root = document.documentElement;

  const update = () => {
    root.style.setProperty('--app-h', `${vv.height}px`);
  };

  update();
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  window.addEventListener('orientationchange', update);

  return () => {
    vv.removeEventListener('resize', update);
    vv.removeEventListener('scroll', update);
    window.removeEventListener('orientationchange', update);
  };
}
