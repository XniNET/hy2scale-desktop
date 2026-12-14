import { shellAction } from '@/api';
import { inAppWindow } from '@/shell/native';

/** A kind of file for the system's dialogs: "YAML", "*.yaml;*.yml". */
export interface FileKind { name: string; pattern: string }

/**
 * Saves `blob` as `name`. In the app's window the system's Save As asks
 * where (no browser download bar); in a browser it downloads. Resolves to
 * false when the user cancelled.
 */
export async function downloadBlob(blob: Blob, name: string, kinds: FileKind[] = []): Promise<boolean> {
  if (inAppWindow()) {
    const r = await shellAction<{ cancelled?: boolean }>('save-file', { name, content: await blob.text(), filters: kinds });
    return !r?.cancelled;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // released after the browser picked it up (at once cancels it in Firefox)
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/**
 * Asks for a file to read. In the app's window the system's Open dialog
 * (the web view's own picker could take the web view down); elsewhere the
 * page's file input, clicked. Resolves to the file, or null (cancelled,
 * or left to the input's own change handler in a browser).
 */
export async function pickFile(kinds: FileKind[], input: HTMLInputElement | null): Promise<File | null> {
  if (!inAppWindow()) {
    input?.click();
    return null;
  }
  const r = await shellAction<{ cancelled?: boolean; name?: string; content?: string }>('open-file', { filters: kinds });
  if (!r || r.cancelled) return null;
  return new File([r.content ?? ''], r.name ?? 'file');
}
