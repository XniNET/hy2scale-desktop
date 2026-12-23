/** How long an installed service that does not answer counts as starting:
 * an update restarts it, and that is no fault to report. */
export const SERVICE_GRACE_MS = 10_000;

export type GateState = 'denied' | 'starting' | 'notRunning' | 'notInstalled';

/** What the page shown without the daemon says, waited ms after it opened. */
export function gateState(service: { installed: boolean; denied?: boolean } | undefined, waited: number): GateState {
  if (!service) return 'starting';
  if (!service.installed) return 'notInstalled';
  if (service.denied) return 'denied';
  return waited < SERVICE_GRACE_MS ? 'starting' : 'notRunning';
}
