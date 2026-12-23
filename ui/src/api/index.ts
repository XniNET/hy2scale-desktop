import { daemon, shell } from './client';
import type {
  DirectSettings, GeoDatabase, GeoMode, GeoPlaces, GeoStatus, MemberCongestionSetting, MemberCongestionView, MemberPathCheck, MemberPathConfig, MemberPathsView, MemberRelayMode, RelayBudget, RelayUsage,
  Forward, ForwardKind, Capture, CaptureSummary, GraphCanvas, ClientMemberRole, ClientNetwork, ClientNetworkPatch, MemberPathStatus, Config, ConfigDoc, Decision, Explain, Flows, GeoAnswer, InviteExpiry, NetworkInvite, LogEntry, PendingAdmission, SetIssues, ShellInfo, State, Status, System, Tree, TrafficSample,
} from './types';

export * from './types';
export { ApiError, isDaemonDown } from './client';

export const getStatus = () => daemon.get<Status>('/status');
export const getSystem = () => daemon.get<System>('/system');
export const getTree = () => daemon.get<Tree>('/tree');
export const getConfig = () => daemon.get<ConfigDoc>('/config');
/** Replaces the configuration; 409 when it changed since `revision`. */
export const putConfig = (config: Config, revision: string) => daemon.put<ConfigDoc>('/config', { revision, config });
export const connect = () => daemon.post<State>('/connect');
export const disconnect = () => daemon.post<State>('/disconnect');
export const getFlows = () => daemon.get<Flows>('/flows');
export const closeFlow = (id: number) => daemon.del<{ closed: number }>(`/flows/${id}`);
export const closeAllFlows = () => daemon.del<{ closed: number }>('/flows');
export const getLogs = (after = 0) => daemon.get<LogEntry[]>(`/logs?after=${after}`);
export const getTraffic = () => daemon.get<TrafficSample[]>('/traffic');
/** The last seven days, an average a minute. */
export const getTrafficMinutes = () => daemon.get<TrafficSample[]>('/traffic/minutes');
export const getCapture = () => daemon.get<Capture>('/capture');
/** What a configuration would capture, without applying it. */
export const previewCapture = (config: Config) => daemon.post<CaptureSummary>('/capture/preview', { config });
export const explain = (x: Explain) => daemon.post<Decision>('/explain', x);
/** The sets that cannot be used, per rule group ('' = the default group). */
export const getRulesCheck = () => daemon.get<Record<string, SetIssues>>('/rules/check');
export const retryGateway = (name: string) => daemon.post<void>(`/gateways/${encodeURIComponent(name)}/retry`);
export const flushDNS = () => daemon.post<void>('/dns/flush');
/** GeoIP of up to 512 addresses (available: a database is loaded). */
export const geoLookup = (ips: string[], lang: string) => daemon.post<GeoAnswer>('/geoip', { ips, lang });

// Client networks.
export const getNetworks = () => daemon.get<ClientNetwork[]>('/networks');
export const getMemberPaths = () => daemon.get<MemberPathStatus[]>('/member-paths');
export const checkMemberPath = (path: string) => daemon.get<MemberPathStatus>(`/member-paths/check?path=${encodeURIComponent(path)}`);
export const createNetwork = (name: string, ipv4_range?: string) => daemon.post<{ id: string }>('/networks/create', { name, ipv4_range });
export const joinNetwork = (invite: string) => daemon.post<{ id: string }>('/networks/join', { invite });
const memberPathsPath = (id: string, device: string) => `/networks/${encodeURIComponent(id)}/members/${encodeURIComponent(device)}/paths`;
export const getMemberPathsOf = (id: string, device: string) => daemon.get<MemberPathsView>(memberPathsPath(id, device));
export const setMemberPathsOf = (id: string, device: string, cfg: MemberPathConfig) => daemon.put<void>(memberPathsPath(id, device), cfg);
export const checkMemberPathOf = (id: string, device: string, path: string) =>
  daemon.get<MemberPathCheck>(`${memberPathsPath(id, device)}/check?path=${encodeURIComponent(path)}`);
const memberCongestionPath = (id: string, device: string) => `/networks/${encodeURIComponent(id)}/members/${encodeURIComponent(device)}/congestion`;
export const getMemberCongestion = (id: string, device: string) => daemon.get<MemberCongestionView>(memberCongestionPath(id, device));
/** Sets how this device sends to the member; the member sets the other way. */
export const setMemberCongestion = (id: string, device: string, send: MemberCongestionSetting) =>
  daemon.put<void>(memberCongestionPath(id, device), { send });
export const getRelayUsage = () => daemon.get<RelayUsage>('/relay');
export const getDirectSettings = () => daemon.get<DirectSettings>('/direct');
export const getGeoStatus = () => daemon.get<GeoStatus>('/geoip/status');
/** Places in the city database: countries, a country's regions, a region's cities. */
export const getGeoPlaces = (country: string, region: string, lang: string) =>
  daemon.get<GeoPlaces>(`/geoip/places?country=${encodeURIComponent(country)}&region=${encodeURIComponent(region)}&lang=${encodeURIComponent(lang)}`);
export const setGeoMode = (mode: GeoMode) => daemon.put<void>('/geoip/mode', { mode });
export const updateGeoNow = () => daemon.post<void>('/geoip/update');
export const uploadGeoDatabase = (file: File, onProgress?: (p: number) => void) => daemon.upload<GeoDatabase>('/geoip/upload', file, onProgress);
export const removeGeoDatabase = (kind: string) => daemon.del<void>(`/geoip/${encodeURIComponent(kind)}`);
export const setDirectSettings = (d: DirectSettings) => daemon.put<void>('/direct', d);
export const setRelayBudget = (b: RelayBudget) => daemon.put<void>('/relay/budget', b);
export const setMemberRelayMode = (mode: MemberRelayMode) => daemon.put<void>('/relay/mode', { mode });
export const patchNetwork = (id: string, p: ClientNetworkPatch) => daemon.patch<void>(`/networks/${encodeURIComponent(id)}`, p);
export const createNetworkInvite = (id: string, expires: InviteExpiry, requires_approval?: boolean) =>
  daemon.post<{ invite: string }>(`/networks/${encodeURIComponent(id)}/invites`, { expires, requires_approval });
export const getNetworkInvites = (id: string) => daemon.get<NetworkInvite[]>(`/networks/${encodeURIComponent(id)}/invites`);
export const revokeNetworkInvite = (id: string, invite: string) =>
  daemon.del<void>(`/networks/${encodeURIComponent(id)}/invites/${encodeURIComponent(invite)}`);
const admissionsPath = (id: string) => `/networks/${encodeURIComponent(id)}/admissions`;
export const getPendingAdmissions = (id: string) => daemon.get<PendingAdmission[]>(admissionsPath(id));
export const resolveAdmission = (id: string, admissionId: string, approve: boolean) =>
  daemon.post<void>(`${admissionsPath(id)}/${encodeURIComponent(admissionId)}`, { approve });
export const leaveNetwork = (id: string) => daemon.del<void>(`/networks/${encodeURIComponent(id)}`);
const memberPath = (id: string, device: string) => `/networks/${encodeURIComponent(id)}/members/${encodeURIComponent(device)}`;
export const setNetworkMemberRole = (id: string, device: string, role: Exclude<ClientMemberRole, 'creator'>) =>
  daemon.patch<void>(memberPath(id, device), { role });
export const removeNetworkMember = (id: string, device: string) => daemon.del<void>(memberPath(id, device));
export const forgetNetworkMember = (id: string, device: string) => daemon.post<void>(`${memberPath(id, device)}/forget`);
export const transferNetwork = (id: string, device: string) => daemon.post<void>(`/networks/${encodeURIComponent(id)}/transfer`, { device });

// Custom canvases of the Nodes topology.
export const getGraphCanvases = () => daemon.get<{ canvases: GraphCanvas[] }>('/graph-canvases');
/** 409 past the canvas limit. */
export const putGraphCanvas = (c: GraphCanvas) =>
  daemon.put<void>(`/graph-canvases/${encodeURIComponent(c.id)}`, { name: c.name, nodes: c.nodes || {}, edges: c.edges || {} });
export const deleteGraphCanvas = (id: string) => daemon.del<void>(`/graph-canvases/${encodeURIComponent(id)}`);

export const getShellInfo = () => shell.info<ShellInfo>();
export const shellAction = shell.act;
export * from './policy';
export * from './quality';

export const getForwards = () => daemon.get<Forward[]>('/forwards');
/** Opens a port on this device whose connections leave through path (port 0: any). */
export const openForward = (path: string, kind: ForwardKind, target: string, port: number) =>
  daemon.post<Forward>('/forwards', { path, kind, target, port });
export const closeForward = (id: string) => daemon.del<void>(`/forwards/${encodeURIComponent(id)}`);
