// Saving a file. In a normal browser tab a link with `download` is enough.
// When the app runs embedded in a host that blocks direct downloads (for
// example a claude.ai artifact), the host may offer a `downloads` capability.

interface DownloadsApi {
  save(req: { filename: string; data: Blob }): Promise<unknown>;
}
interface Host {
  use(name: 'downloads'): Promise<DownloadsApi | null>;
}

export type SaveOutcome = 'saved' | 'declined' | 'failed';

export async function saveFile(filename: string, bytes: Uint8Array, type: string): Promise<SaveOutcome> {
  const blob = new Blob([bytes as BlobPart], { type });
  const host = (window as unknown as { claude?: Host }).claude;
  if (host?.use) {
    try {
      const downloads = await host.use('downloads');
      if (downloads) {
        await downloads.save({ filename, data: blob });
        return 'saved';
      }
    } catch (e) {
      return (e as { code?: string })?.code === 'declined' ? 'declined' : 'failed';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'saved';
}
