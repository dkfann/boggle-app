import * as THREE from 'three';

const TEXTURE_SIZE = 256;
const cache = new Map<string, THREE.CanvasTexture>();

/**
 * A letter rasterized onto an offscreen canvas, reusing the app's own 'DM
 * Sans' font (already loaded for the rest of the UI) rather than pulling in
 * a separate SDF text renderer and its own font asset. Only ~27 distinct
 * glyphs ever exist (A-Z, "Qu", "?"), so each is drawn once and cached.
 */
export function getLetterTexture(letter: string, variant: 'normal' | 'hidden'): THREE.CanvasTexture {
  const label = variant === 'hidden' ? '?' : letter;
  const key = `${variant}:${label}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TEXTURE_SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
  ctx.font = `700 ${label.length > 1 ? 130 : 170}px 'DM Sans', sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = variant === 'hidden' ? '#64708a' : '#241a10';
  ctx.fillText(label, TEXTURE_SIZE / 2, TEXTURE_SIZE / 2 + 8);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  cache.set(key, texture);
  return texture;
}

/**
 * 'DM Sans' loads asynchronously (a <link> in index.html); if a texture is
 * drawn before it resolves, the glyph falls back to the generic sans-serif
 * for one frame. Re-drawing every cached texture once the font is ready
 * fixes that without needing to delay the first render.
 */
export function redrawOnFontReady(onReady: () => void): void {
  document.fonts.ready.then(() => {
    for (const [key, texture] of cache) {
      const [variant, label] = key.split(':') as ['normal' | 'hidden', string];
      const canvas = texture.image as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
      ctx.font = `700 ${label.length > 1 ? 130 : 170}px 'DM Sans', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = variant === 'hidden' ? '#64708a' : '#241a10';
      ctx.fillText(label, TEXTURE_SIZE / 2, TEXTURE_SIZE / 2 + 8);
      texture.needsUpdate = true;
    }
    onReady();
  });
}
