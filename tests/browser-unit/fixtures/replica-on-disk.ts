import type { Page } from '@playwright/test';

/** Whether a segment a replica HEAD of the origin lists holds `wanted`: what a reopen reads (a segment is
 * written before its HEAD). Reads OPFS alone: no question to the owner, so no flush. */
export const onDisk = (page: Page, wanted: string) =>
  page.evaluate(async (wanted) => {
    const text = (dir: FileSystemDirectoryHandle, name: string) =>
      dir
        .getFileHandle(name)
        .then((handle) => handle.getFile())
        .then((file) => file.text())
        .catch(() => null);
    const walk = async (dir: FileSystemDirectoryHandle): Promise<boolean> => {
      const head = await text(dir, 'HEAD');
      if (head !== null) {
        let segments: unknown = [];
        try {
          segments = (JSON.parse(head) as { segments?: unknown }).segments;
        } catch {}
        if (Array.isArray(segments))
          for (const digest of segments)
            if ((await text(dir, `segment-${String(digest)}.bin`))?.includes(wanted)) return true;
      }
      for await (const entry of dir.values())
        if (entry.kind === 'directory' && (await walk(entry as FileSystemDirectoryHandle)))
          return true;
      return false;
    };
    return walk(await navigator.storage.getDirectory());
  }, wanted);
