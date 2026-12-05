// Canvas helpers for the Kindle fixes: draw SVG to PNG, shrink large images.

async function loadImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // Revoke after decoding: the image keeps its pixels.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function toPng(canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(async (b) => (b ? resolve(new Uint8Array(await b.arrayBuffer())) : reject(new Error('toBlob failed'))), type, quality),
  );
}

/** Draw an SVG document to a PNG, at twice its size for sharpness (at most 2000 px a side). */
export async function rasterizeSvg(svg: string): Promise<Uint8Array> {
  const img = await loadImage(new Blob([svg], { type: 'image/svg+xml' }));
  const w = img.naturalWidth || 800;
  const h = img.naturalHeight || 600;
  const scale = Math.min(2, 2000 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return toPng(canvas);
}

/** Shrink a PNG or JPEG so its longest side is at most `maxSide`; other formats are returned unchanged. */
export async function resizeImage(bytes: Uint8Array, mediaType: string, maxSide: number): Promise<Uint8Array> {
  if (mediaType !== 'image/png' && mediaType !== 'image/jpeg') return bytes;
  const img = await loadImage(new Blob([bytes as BlobPart], { type: mediaType }));
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale >= 1) return bytes;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d')!;
  if (mediaType === 'image/jpeg') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return toPng(canvas, mediaType, mediaType === 'image/jpeg' ? 0.85 : undefined);
}
