import { daemon } from './client';

// Public rendezvous (plan 11.8): services that help client-network members
// find each other when they share no hy2scale node. Control traffic only.

export type RendezvousKind = 'dht' | 'nostr' | 'mqtt' | 'stun';

export interface RendezvousHealth {
  /** last successful use, RFC 3339 */
  last_ok: string | null;
  latency_ms: number | null;
  error: string;
  /** last try, success or failure (GitHub addresses) */
  checked?: string | null;
}

export interface RendezvousEndpoint {
  id: string;
  kind: RendezvousKind;
  /** host:port, URL or a short description (DHT: the router set) */
  address: string;
  /** allowed: may be used; needs_permission: the operator has not allowed it */
  status: 'allowed' | 'needs_permission';
  /** added by the user */
  custom: boolean;
  enabled: boolean;
  /** disabled by the public-services list */
  denied?: boolean;
  health: RendezvousHealth | null;
}

export interface RendezvousNetwork { id: string; name: string; public: boolean }

/** A GitHub address: "origin" (GitHub itself) or a mirror template. */
export interface GitHubAddress {
  address: string;
  origin: boolean;
  health: RendezvousHealth | null;
}

/** Where the signed public-services list is fetched from, and the list in use. */
export interface RendezvousGitHub {
  /** addresses for repository files (the list), in order */
  raw: GitHubAddress[];
  /** addresses for release downloads, in order */
  release: GitHubAddress[];
  /** the list in use: the user's own file, the published (signed) one or the built-in one */
  source: 'local' | 'signed' | 'builtin';
  /** the local file exists but is not a valid list */
  local_error: string;
  /** the newest published list (0: none yet) */
  sequence: number;
  expires: string | null;
  last_check: string | null;
  error: string;
}

/** A kind of service with its own switch. */
export interface RendezvousKindView {
  kind: RendezvousKind;
  /** not switched off, and at least one usable endpoint is on */
  enabled: boolean;
  /** no endpoint of this kind may be used (none, all need permission, or all denied) */
  locked: boolean;
  count: number;
}

export interface Rendezvous {
  /** the device never uses public services */
  never_public: boolean;
  /** release builds cannot enable endpoints that need permission */
  permission_mode: 'release' | 'dev';
  endpoints: RendezvousEndpoint[];
  kinds: RendezvousKindView[];
  networks: RendezvousNetwork[];
  github: RendezvousGitHub;
}

export const getRendezvous = () => daemon.get<Rendezvous>('/rendezvous');
export const patchRendezvous = (p: { never_public: boolean }) => daemon.patch<void>('/rendezvous', p);
/** Fetch the public-services list now. */
export const refreshPublicList = () => daemon.post<void>('/rendezvous/refresh', {});
/** Switch a kind of service on or off as a whole. */
export const setKindEnabled = (kind: RendezvousKind, enabled: boolean) =>
  daemon.patch<void>(`/rendezvous/kinds/${encodeURIComponent(kind)}`, { enabled });
export const setEndpointEnabled = (id: string, enabled: boolean) =>
  daemon.patch<void>(`/rendezvous/endpoints/${encodeURIComponent(id)}`, { enabled });
export const addEndpoint = (kind: 'nostr' | 'mqtt', address: string) => daemon.post<RendezvousEndpoint>('/rendezvous/endpoints', { kind, address });
export const removeEndpoint = (id: string) => daemon.del<void>(`/rendezvous/endpoints/${encodeURIComponent(id)}`);
/** A network's own public-rendezvous setting (creator and admins). */
export const setNetworkPublic = (id: string, on: boolean) => daemon.patch<void>(`/networks/${encodeURIComponent(id)}`, { public: on });
