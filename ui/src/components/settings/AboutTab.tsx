import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Card, DetailGrid, IconButton, IconCopy, IconExternalLink, IconGithub, toast } from '@hy2scale/ui';
import { getShellInfo, getSystem, shellAction } from '@/api';
import BrandLogo from '@/components/BrandLogo';
import { useLive } from '@/store/live';
import { copyToClipboard } from '@/utils/clipboard';

const CLIENT_URL = 'https://github.com/xninets/hy2scale-desktop';
const CORE_URL = 'https://github.com/FrankoonG/hy2scale';

function ExtLink({ url, children }: { url: string; children: React.ReactNode }) {
  const open = (e: React.MouseEvent) => {
    e.preventDefault();
    shellAction('open-url', { url }).catch((err) => toast.error(String((err as Error).message || err)));
  };
  return <a className="about-link" href={url} onClick={open} rel="noreferrer">{children}</a>;
}

export default function AboutTab() {
  const { t } = useTranslation();
  const status = useLive((s) => s.status);
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: getSystem });
  const version = info?.version || sys?.version || '';
  const core = status?.core_version || sys?.core_version || '';
  const platform = info ? `${info.os}/${info.arch}` : sys ? `${sys.os}/${sys.arch}` : '';
  const instance = sys?.instance || '';

  const copy = async () => {
    if (await copyToClipboard(instance)) toast.success(t('app.copied'));
  };

  return (
    <div className="about">
      <div className="about-hero">
        <div className="about-logo"><BrandLogo size={56} /></div>
        <div className="about-title">
          <h2 className="about-name">HY2 SCALE</h2>
          <p className="about-tagline">{t('about.tagline')}</p>
          <div className="about-chips">
            {version && <span className="about-chip">{version}</span>}
            {core && <span className="about-chip">core {core}</span>}
            {platform && <span className="about-chip">{platform}</span>}
          </div>
        </div>
        <div className="about-links">
          <ExtLink url={CLIENT_URL}><IconGithub size={14} />{t('about.source')}<IconExternalLink size={12} /></ExtLink>
          <ExtLink url={CORE_URL}><IconGithub size={14} />hy2scale<IconExternalLink size={12} /></ExtLink>
        </div>
      </div>
      <Card title={t('about.build')}>
        <DetailGrid variant="plain" items={[
          [t('about.version'), version || '—'],
          [t('about.core'), core || '—'],
          [t('about.platform'), platform || '—'],
          [t('about.license'), 'GPL-3.0'],
          { key: 'instance', label: t('about.instance'), value: (
            <span className="sys-copy">
              <span className="mono">{instance || '—'}</span>
              {instance && <IconButton icon={IconCopy} label={t('about.copy')} variant="subtle" iconSize={14} onClick={copy} />}
            </span>
          ) },
        ]} />
      </Card>
    </div>
  );
}
