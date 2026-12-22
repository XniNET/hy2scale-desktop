import { useTranslation } from 'react-i18next';
import { Badge, Tooltip } from '@hy2scale/ui';
import type { FlowInfo } from '@/api';
import { UNUSABLE_SET, ruleText } from './flowUtils';
import AppIcon from './AppIcon';
import { appName, appPathOf, partName } from './apps';
import { PublicIP } from '@/components/geo/CountryFlag';

/** An exit path as hops: G1 / X. */
export function PathHops({ path }: { path: string }) {
  return (
    <span className="exit-path">
      {path.split('/').map((hop, i) => (
        <span key={i}>
          {i > 0 && <span className="exit-path-sep">/</span>}
          <span className="exit-hop">{hop}</span>
        </span>
      ))}
    </span>
  );
}

/** Where a flow went: exit path (mode badge, +N), Direct, Denied, Failed. */
export function RouteCell({ f }: { f: FlowInfo }) {
  const { t } = useTranslation();
  switch (f.action) {
    case 'deny':
      return <Badge variant="red">{t('flows.act.deny')}</Badge>;
    case 'reject':
      return <Badge variant="red">{t('flows.act.reject')}</Badge>;
    case 'failed':
      return (
        <Tooltip content={<div className="flow-tip">{f.error || t('flows.act.failed')}</div>}>
          <Badge variant="orange">{t('flows.act.failed')}</Badge>
        </Tooltip>
      );
    case 'exit': {
      const paths = f.paths || [];
      if (!paths.length) return <span className="text-muted">—</span>;
      const used = new Set(f.via || []);
      // the path actually taken leads (quality picks one of several)
      const shown = f.via?.[0] ?? paths[0];
      const extra = paths.length - 1;
      const mode = f.mode === 'quality' ? <Badge variant="green">{t('exit.modeQualityShort')}</Badge>
        : f.mode === 'aggregate' ? <Badge variant="blue">{t('exit.modeAggregateShort')}</Badge> : null;
      return (
        <span className="exit-cell">
          <PathHops path={shown} />
          {mode}
          {extra > 0 && (
            <Tooltip content={
              <div>
                {paths.map((p, i) => (
                  <div key={i} className="cell-small">
                    <span className="text-muted">{i === 0 ? t('exit.primary') : t('exit.fallback', { n: i })} </span>
                    <PathHops path={p} />
                    {used.has(p) && <Badge variant="green">{t('flows.inUse')}</Badge>}
                  </div>
                ))}
              </div>
            }>
              <Badge variant="muted">+{extra}</Badge>
            </Tooltip>
          )}
        </span>
      );
    }
    default:
      return <span className="text-muted">{t('flows.act.default')}</span>;
  }
}

/** The rule that decided: "set › rule", Default, or a dash. */
export function RuleCell({ f }: { f: FlowInfo }) {
  const { t } = useTranslation();
  // rejected because the rule group in use cannot take traffic
  if (f.policy === UNUSABLE_SET) return <span className="flow-unusable">{t('flows.reason.unusable')}</span>;
  if (f.reason === 'default') return <span>{t('flows.reason.default')}</span>;
  const text = ruleText(f);
  if (text) return <span>{text}</span>;
  if (f.reason === 'direct') return <span>{t('flows.reason.direct')}</span>;
  return <span className="text-muted">—</span>;
}

/** Host (bold) over the address (mono, muted). */
export function DestCell({ f }: { f: FlowInfo }) {
  if (!f.host) return <span className="flow-dest"><b className="flow-mono">{f.dst}</b></span>;
  return (
    <span className="flow-dest">
      <b>{f.host}</b>
      <span className="flow-sub">{f.dst}</span>
    </span>
  );
}

/** The app that opened the flow, over its program (when another) and process id. */
export function AppCell({ f }: { f: FlowInfo }) {
  if (!f.process) return <span className="text-muted">—</span>;
  return (
    <span className="flow-app-cell" title={f.process_path || undefined}>
      <AppIcon name={appName(f)} path={appPathOf(f)} size={18} />
      <span className="flow-dest"><b>{appName(f)}</b>
        <span className="flow-sub">{[partName(f), f.pid || ''].filter(Boolean).join(' · ')}</span></span>
    </span>
  );
}

export function ProtoBadge({ net }: { net: string }) {
  return <Badge variant={net === 'udp' ? 'blue' : 'muted'}>{net.toUpperCase()}</Badge>;
}

/** Where a flow left: the public address it left from (the exit's, or this device's when direct), with its flag. */
export function EgressCell({ f, of }: { f: FlowInfo; of: (f: FlowInfo) => { path?: string; ip?: string } }) {
  const { t } = useTranslation();
  const { path, ip } = of(f);
  if (!ip) return <span className="text-muted">—</span>;
  return <PublicIP ip={ip} className="flow-egress" title={path ?? t('flows.act.default')} />;
}
