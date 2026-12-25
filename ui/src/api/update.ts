import { daemon } from './client';

// The client's own updates (internal/update): found and downloaded by the
// daemon, put in place by the app (shell action "apply-update").

export type UpdateChannel = 'stable' | 'pre';

export interface UpdateStatus {
  /** the running service's version */
  current: string;
  channel: UpdateChannel;
  /** checked on schedule */
  auto: boolean;
  state: 'idle' | 'available' | 'downloading' | 'ready';
  checking: boolean;
  /** the newer version (not when idle) */
  release?: { version: string; published?: string; size: number; page: string };
  /** bytes downloaded so far */
  done?: number;
  /** what went wrong last */
  error?: 'unreachable' | 'invalid' | 'download' | 'disk';
  /** RFC 3339 */
  last_check?: string;
}

export const getUpdate = () => daemon.get<UpdateStatus>('/update');
export const patchUpdate = (p: { channel?: UpdateChannel; auto?: boolean }) => daemon.patch<UpdateStatus>('/update', p);
/** Looks for a newer version now; answers once done. */
export const checkUpdate = () => daemon.post<UpdateStatus>('/update/check');
export const downloadUpdate = () => daemon.post<UpdateStatus>('/update/download');
export const cancelUpdate = () => daemon.post<void>('/update/cancel');
