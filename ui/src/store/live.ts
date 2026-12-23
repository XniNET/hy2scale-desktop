// The daemon's live state, fed by one server-sent event stream
// (/api/v1/events): the status every second, the node tree when it
// changes, log lines as they come and, while a page asks for them, the
// flows. Pages read it with useLive(selector); nothing polls.
import { create } from 'zustand';
import type { ConfigDoc, Flows, LiveEvent, LogEntry, Status, Tree } from '@/api';
import { getLogs, getTraffic, getTrafficMinutes } from '@/api';
import { queryClient } from '@/queryClient';
import { TrafficHistory } from './traffic';
import { LogFeed } from './logFeed';

const LOG_MAX = 2000;

export interface LiveState {
  /** the stream is open and the daemon answers */
  connected: boolean;
  /** the daemon cannot be reached (not installed or not running) */
  daemonDown: boolean;
  daemonError?: string;
  status: Status | null;
  tree: Tree;
  flows: Flows | null;
  /** the install under way (or last): the steps reached, and how it ended */
  install: { steps: string[]; end: 'done' | 'failed' | null } | null;
  logs: LogEntry[];
  /** Changes on startup and reconnect. Live samples are read at the chosen refresh interval. */
  trafficSync: number;
  /** when the last status arrived (ms) */
  at: number;
}

export const useLive = create<LiveState>(() => ({
  connected: false,
  daemonDown: false,
  status: null,
  tree: {},
  flows: null,
  install: null,
  logs: [],
  trafficSync: 0,
  at: 0,
}));

let es: EventSource | null = null;
let flowSubs = 0;
const logFeed = new LogFeed(LOG_MAX);
let primed = false;

export const trafficHistory = new TrafficHistory();

function addLogs(entries: LogEntry[]) {
  if (logFeed.add(entries)) useLive.setState({ logs: logFeed.lines });
}

/** Fetches what the stream does not replay: the log so far and the traffic history. */
async function prime() {
  try {
    const [logs, traffic, minutes] = await Promise.all([
      getLogs(logFeed.last), getTraffic(),
      // a daemon older than the app has none
      getTrafficMinutes().catch(() => []),
    ]);
    addLogs(logs);
    trafficHistory.backfillMinutes(minutes);
    trafficHistory.backfill(traffic);
    useLive.setState((s) => ({ trafficSync: s.trafficSync + 1 }));
    primed = true;
  } catch { /* the stream will say why */ }
}

/** The configuration changed elsewhere (another window, the tray, the
 * command-line tool): fetch it again, so that every window shows it. */
function followConfig(revision?: string) {
  if (!revision) return;
  const doc = queryClient.getQueryData<ConfigDoc>(['config']);
  if (doc && doc.revision !== revision && !queryClient.isFetching({ queryKey: ['config'] })) {
    void queryClient.invalidateQueries({ queryKey: ['config'] });
  }
}

function onEvent(ev: LiveEvent) {
  switch (ev.type) {
    case 'status': {
      const first = !useLive.getState().connected;
      // the daemon is back (started, installed, or a portable run's):
      // what was fetched while it was away failed, so fetch it again
      if (useLive.getState().daemonDown) void queryClient.invalidateQueries();
      const at = Date.now();
      const { up_rate, down_rate } = ev.data.traffic;
      trafficHistory.add(Math.floor(at / 1000), up_rate, down_rate);
      if (logFeed.daemon(ev.data.started)) {
        // another daemon (an update, a restart): its log is its own
        primed = false;
        useLive.setState({ logs: [] });
      }
      useLive.setState({ status: ev.data, connected: true, daemonDown: false, daemonError: undefined, at });
      if (first || !primed) prime();
      followConfig(ev.data.config_revision);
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
    case 'install': {
      // an install's progress: "auth" starts it, then its steps, then
      // done or failed
      const step = String((ev.data as { step?: string })?.step ?? '');
      if (step === 'auth') useLive.setState({ install: { steps: ['auth'], end: null } });
      else if (step === 'done' || step === 'failed') {
        useLive.setState((s) => ({ install: { steps: s.install?.steps ?? [], end: step } }));
      } else if (step) {
        useLive.setState((s) => ({ install: { steps: [...(s.install?.steps ?? []), step], end: null } }));
      }
      break;
    }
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
  logFeed.clear();
  useLive.setState({ logs: [] });
}
