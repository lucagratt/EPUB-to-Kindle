// Prepare a cover image chosen by the user. JPEG and PNG within a sensible
// size are kept as they are; anything else is redrawn as JPEG.

const MAX_SIDE = 2560;

export async function prepareCover(file: File): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const bitmap = await createImageBitmap(file);
  const keep = (file.type === 'image/jpeg' || file.type === 'image/png') && Math.max(bitmap.width, bitmap.height) <= MAX_SIDE;
  if (keep) {
    bitmap.close();
    return { bytes: new Uint8Array(await file.arrayBuffer()), mediaType: file.type };
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.9),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mediaType: 'image/jpeg' };
}
