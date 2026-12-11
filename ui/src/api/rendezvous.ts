import { daemon } from './client';

// Public rendezvous (plan 11.8): services that help client-network members
// find each other when they share no hy2scale node. Control traffic only.

export type RendezvousKind = 'dht' | 'nostr' | 'mqtt' | 'stun';

export interface RendezvousHealth {
  /** last successful use, RFC 3339 */
  last_ok: string | null;
  latency_ms: number | null;
  error: string;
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
  /** disabled by the maintainers' signed list */
  denied?: boolean;
  health: RendezvousHealth | null;
}

export interface RendezvousNetwork { id: string; name: string; public: boolean }

export interface Rendezvous {
  /** the device never uses public services */
  never_public: boolean;
  /** release builds cannot enable endpoints that need permission */
  permission_mode: 'release' | 'dev';
  endpoints: RendezvousEndpoint[];
  networks: RendezvousNetwork[];
}

export const getRendezvous = () => daemon.get<Rendezvous>('/rendezvous');
export const patchRendezvous = (p: { never_public: boolean }) => daemon.patch<void>('/rendezvous', p);
export const setEndpointEnabled = (id: string, enabled: boolean) =>
  daemon.patch<void>(`/rendezvous/endpoints/${encodeURIComponent(id)}`, { enabled });
export const addEndpoint = (kind: 'nostr' | 'mqtt', address: string) => daemon.post<RendezvousEndpoint>('/rendezvous/endpoints', { kind, address });
export const removeEndpoint = (id: string) => daemon.del<void>(`/rendezvous/endpoints/${encodeURIComponent(id)}`);
/** A network's own public-rendezvous setting (creator and admins). */
export const setNetworkPublic = (id: string, on: boolean) => daemon.patch<void>(`/networks/${encodeURIComponent(id)}`, { public: on });
