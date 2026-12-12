// The daemon's live state, fed by one server-sent event stream
// (/api/v1/events): the status every second, the node tree when it
// changes, log lines as they come and, while a page asks for them, the
// flows. Pages read it with useLive(selector); nothing polls.
import { create } from 'zustand';
import type { Flows, LiveEvent, LogEntry, Status, Tree, TrafficSample } from '@/api';
import { getLogs, getTraffic } from '@/api';

const LOG_MAX = 2000;
const TRAFFIC_MAX = 300;

export interface LiveState {
  /** the stream is open and the daemon answers */
  connected: boolean;
  /** the daemon cannot be reached (not installed or not running) */
  daemonDown: boolean;
  daemonError?: string;
  status: Status | null;
  tree: Tree;
  flows: Flows | null;
  logs: LogEntry[];
  traffic: TrafficSample[];
  /** when the last status arrived (ms) */
  at: number;
}

export const useLive = create<LiveState>(() => ({
  connected: false,
  daemonDown: false,
  status: null,
  tree: {},
  flows: null,
  logs: [],
  traffic: [],
  at: 0,
}));

let es: EventSource | null = null;
let flowSubs = 0;
let lastLogSeq = 0;
let primed = false;

function sample(st: Status): TrafficSample {
  const t = st.traffic;
  return {
    t: Math.floor(Date.now() / 1000),
    exit_up: t.exit_up_rate,
    exit_down: t.exit_down_rate,
    direct_up: Math.max(0, t.up_rate - t.exit_up_rate),
    direct_down: Math.max(0, t.down_rate - t.exit_down_rate),
  };
}

function addLogs(entries: LogEntry[]) {
  const fresh = entries.filter((e) => e.seq > lastLogSeq);
  if (!fresh.length) return;
  lastLogSeq = fresh[fresh.length - 1].seq;
  useLive.setState((s) => {
    const logs = s.logs.concat(fresh);
    return { logs: logs.length > LOG_MAX ? logs.slice(logs.length - LOG_MAX) : logs };
  });
}

/** Fetches what the stream does not replay: the log so far and the traffic history. */
async function prime() {
  try {
    const [logs, traffic] = await Promise.all([getLogs(lastLogSeq), getTraffic()]);
    addLogs(logs);
    useLive.setState((s) => (s.traffic.length >= traffic.length ? {} : { traffic }));
    primed = true;
  } catch { /* the stream will say why */ }
}

function onEvent(ev: LiveEvent) {
  switch (ev.type) {
    case 'status': {
      const first = !useLive.getState().connected;
      useLive.setState((s) => {
        const traffic = s.traffic.concat(sample(ev.data));
        return {
          status: ev.data,
          connected: true,
          daemonDown: false,
          daemonError: undefined,
          at: Date.now(),
          traffic: traffic.length > TRAFFIC_MAX ? traffic.slice(traffic.length - TRAFFIC_MAX) : traffic,
        };
      });
      if (first || !primed) prime();
      break;
    }
    case 'tree':
      useLive.setState({ tree: ev.data || {} });
      break;
    case 'log':
      addLogs([ev.data]);
      break;
    case 'flows':
      useLive.setState({ flows: ev.data });
      break;
    case 'daemon':
      if (!ev.data.up) {
        primed = false;
        useLive.setState({ connected: false, daemonDown: true, daemonError: ev.data.error, status: null, flows: null });
      }
      break;
    case 'navigate':
      // the tray popover asked the main window to open a page
      window.dispatchEvent(new CustomEvent('hy-navigate', { detail: ev.data }));
      break;
    default:
      break;
  }
}

function open() {
  es?.close();
  es = new EventSource(`/api/v1/events${flowStream ? '?flows=1' : ''}`, { withCredentials: true });
  es.onmessage = (m) => {
    try { onEvent(JSON.parse(m.data)); } catch { /* a malformed line */ }
  };
  es.onerror = () => {
    // the browser retries by itself (retry: 2000); a closed source is reopened
    useLive.setState({ connected: false });
    if (es && es.readyState === EventSource.CLOSED) setTimeout(open, 3000);
  };
}

/**
 * Starts the stream (once, at startup), flows included from the start so
 * the connection list is there the moment it is opened.
 */
export function startLive() {
  if (es) return;
  subscribeFlows();
  if (!es) open();
}

let dropFlows: ReturnType<typeof setTimeout> | null = null;
let flowStream = false; // the open stream carries flows

/**
 * While mounted, the stream also carries the flows. Dropping them waits a
 * moment, so going from one page that wants flows to another does not
 * reopen the stream twice.
 */
export function subscribeFlows(): () => void {
  flowSubs++;
  if (dropFlows) { clearTimeout(dropFlows); dropFlows = null; }
  if (!flowStream) { flowStream = true; open(); }
  return () => {
    flowSubs--;
    if (flowSubs > 0) return;
    if (dropFlows) clearTimeout(dropFlows);
    dropFlows = setTimeout(() => {
      dropFlows = null;
      if (flowSubs > 0 || !flowStream) return;
      flowStream = false;
      useLive.setState({ flows: null });
      open();
    }, 1500);
  };
}

/** Clears the log view (the daemon keeps its own). */
export function clearLogs() {
  useLive.setState({ logs: [] });
}
