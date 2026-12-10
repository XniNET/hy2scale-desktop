import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, FieldLabel, KeyValue, KeyValueList, Tooltip } from '@hy2scale/ui';
import type { Decision, PolicyConfig } from '@/api';
import { policyName, ruleName } from './ruleNames';

const ACTION_TONE = { exit: 'green', default: 'muted', deny: 'red', reject: 'red' } as const;

/** "G1/X" as hops: G1 / X. */
export function PathHops({ path }: { path: string }) {
  return (
    <span className="exit-path">
      {path.split('/').map((hop, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="exit-path-sep"> / </span>}
          <span className="exit-hop">{hop}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** The outcome of a route test. */
export default function DecisionView({ d, policy }: { d: Decision; policy?: PolicyConfig | null }) {
  const { t } = useTranslation();
  const setLabel = (id?: string, name?: string) =>
    name || policyName(policy, id) || (id === 'direct' ? t('policy.direct') : id || '');
  const ruleLabel = (id: string | undefined, setId: string | undefined, name: string | undefined, path: number[] | undefined, otherwise?: boolean) => {
    const pos = (path || []).join('.');
    const n = name || ruleName(policy, setId, id);
    if (n) return n;
    if (otherwise) return pos ? `${t('policy.ruleN', { n: pos })} · ${t('policy.otherwise')}` : t('policy.otherwise');
    if (pos) return t('policy.ruleN', { n: pos });
    return id || '';
  };

  const pol = setLabel(d.policy, d.policy_name);
  const rule = ruleLabel(d.rule, d.policy, d.rule_name, d.rule_path, !d.rule && d.reason === 'default');
  const pos = (d.rule_path || []).join('.');
  const paths = d.paths || [];
  const mode = d.mode === 'quality'
    ? <Tooltip content={t('exit.modeStability')}><span><Badge variant="green">{t('exit.modeQualityShort')}</Badge></span></Tooltip>
    : d.mode === 'aggregate'
      ? <Tooltip content={t('exit.modeSpeed')}><span><Badge variant="blue">{t('exit.modeAggregateShort')}</Badge></span></Tooltip>
      : null;
  const fields = Object.entries(d.fields || {});

  return (
    <div className="tool-result" data-testid="route-result">
      <div className="tool-result-head">
        <Badge variant={ACTION_TONE[d.action] ?? 'muted'}>{t(`tools.action.${d.action}`)}</Badge>
        {d.action === 'exit' && paths.length > 0 && (
          <span className="tool-result-paths">
            {paths.map((p) => <PathHops key={p} path={p} />)}
            {mode}
          </span>
        )}
        <Badge variant={d.captured ? 'blue' : 'muted'} className="tool-result-cap">
          {t(d.captured ? 'tools.capturedYes' : 'tools.capturedNo')}
        </Badge>
      </div>
      {!d.captured && <div className="tool-note">{t('tools.notCaptured')}</div>}
      {d.error && <div className="tool-note error">{t('tools.resolveError')}: {d.error}</div>}
      <KeyValueList variant="compact">
        {(pol || rule) && (
          <KeyValue label={t('tools.rule')}>
            <span className="tool-rule">
              {pol && <b>{pol}</b>}
              {pol && rule && <span className="muted"> › </span>}
              {rule}
              {pos && <span className="tool-pos">{pos}</span>}
            </span>
          </KeyValue>
        )}
        {d.reason && <KeyValue label={t('tools.reason')}>{t(`tools.reason.${d.reason}`, { defaultValue: d.reason })}</KeyValue>}
        {(d.chain?.length ?? 0) > 0 && (
          <KeyValue label={t('tools.chain')}>
            <div className="tool-chain">
              {d.chain!.map((h, i) => (
                <div key={i} className="tool-hop">
                  <span className="tool-depth">{h.depth}</span>
                  <b>{setLabel(h.policy, h.policy_name)}</b>
                  <span className="muted">› {ruleLabel(h.rule, h.policy, h.rule_name, h.path, h.otherwise)}</span>
                </div>
              ))}
            </div>
          </KeyValue>
        )}
      </KeyValueList>
      {fields.length > 0 && (
        <div className="tool-fields">
          <FieldLabel>{t('tools.fields')}</FieldLabel>
          <KeyValueList variant="compact">
            {fields.map(([k, v]) => (
              <KeyValue key={k} label={t(`policy.field.${k}`, { defaultValue: k })} mono>{v}</KeyValue>
            ))}
          </KeyValueList>
        </div>
      )}
    </div>
  );
}
