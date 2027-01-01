import { getCachedImageUrl, loadCachedImage } from '../core/imageCache';

export function cachedImg(node: HTMLImageElement, src: string) {
  let current = src;

  const setState = (state: 'loading' | 'loaded' | 'error') => {
    node.classList.remove('img-loading', 'img-loaded', 'img-error');
    node.classList.add(`img-${state}`);
    const parent = node.parentElement;
    if (parent) {
      parent.classList.remove('is-img-loading', 'is-img-loaded', 'is-img-error');
      parent.classList.add(`is-img-${state}`);
    }
  };

  const markLoaded = () => setState('loaded');
  const markError = () => setState('error');

  node.addEventListener('load', markLoaded);
  node.addEventListener('error', markError);

  function apply(url: string) {
    current = url;
    setState('loading');
    const hit = getCachedImageUrl(url);
    if (hit) {
      node.src = hit;
      if (node.complete && node.naturalWidth > 0) markLoaded();
      return;
    }
    void loadCachedImage(url).then((resolved) => {
      if (current === url) {
        node.src = resolved;
        if (node.complete && node.naturalWidth > 0) markLoaded();
      }
    });
  }

  apply(src);

  return {
    update(next: string) {
      if (next !== current) apply(next);
    },
    destroy() {
      node.removeEventListener('load', markLoaded);
      node.removeEventListener('error', markError);
    },
  };
}
