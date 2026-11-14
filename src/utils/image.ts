/**
 * Shrinks an image (any data URL the browser can draw) into a square PNG thumbnail.
 * The image is scaled to fit, centered, with a transparent background.
 */
export function makeThumbnail(dataUrl: string, size = 64): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      // SVGs without width/height report 0 × 0: draw them at the target size.
      const width = image.naturalWidth || size;
      const height = image.naturalHeight || size;
      const scale = Math.min(size / width, size / height, 1) || 1;
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(w, h);
      canvas.height = Math.max(w, h);
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Cannot draw the image.'));
        return;
      }
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      resolve(canvas.toDataURL('image/png'));
    };
    image.onerror = () => reject(new Error('This file is not an image the app can display.'));
    image.src = dataUrl;
  });
}
