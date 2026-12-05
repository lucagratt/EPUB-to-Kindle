// Draw a simple typographic cover (title and author) when a book has none,
// so Kindle shows something better than its generic placeholder.

const W = 1200;
const H = 1800;

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export async function generateCover(title: string, author: string): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#203a5c';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#c8aa5a';
  ctx.lineWidth = 6;
  ctx.strokeRect(60, 60, W - 120, H - 120);

  ctx.fillStyle = '#f4ecd8';
  ctx.textAlign = 'center';
  let size = 120;
  let lines: string[];
  do {
    ctx.font = `600 ${size}px Georgia, 'Times New Roman', serif`;
    lines = wrap(ctx, title || 'Senza titolo', W - 260);
    size -= 8;
  } while (lines.length * size * 1.2 > 700 && size > 48);
  const lineHeight = size * 1.25;
  let y = H * 0.38 - ((lines.length - 1) * lineHeight) / 2;
  for (const l of lines) {
    ctx.fillText(l, W / 2, y);
    y += lineHeight;
  }
  ctx.fillStyle = '#c8aa5a';
  ctx.fillRect(W / 2 - 80, y + 20, 160, 4);
  if (author) {
    ctx.fillStyle = '#f4ecd8';
    ctx.font = `400 64px Georgia, 'Times New Roman', serif`;
    wrap(ctx, author, W - 260)
      .slice(0, 2)
      .forEach((l, i) => ctx.fillText(l, W / 2, H * 0.78 + i * 80));
  }
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.9),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mediaType: 'image/jpeg' };
}
