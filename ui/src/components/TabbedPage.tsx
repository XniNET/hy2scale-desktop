import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { TabPanel } from '@hy2scale/ui';
import { AreaList } from '@/shell/area';

export interface PageTab {
  key: string;
  label: string;
  disabled?: boolean;
  render: () => ReactNode;
}

/** A page of the console layout made of sub-pages, which its directory lists; panels slide by their order. */
export default function TabbedPage({ tabs, initial, title, onTab }: {
  tabs: PageTab[]; initial?: string; title?: string;
  /** told the sub-page shown (its own actions belong to the page) */
  onTab?: (key: string) => void;
}) {
  // another page may open a given sub-page (state: { tab })
  const location = useLocation();
  const asked = (location.state as { tab?: string } | null)?.tab;
  const [tab, setTab] = useState(asked ?? initial ?? tabs[0].key);
  useEffect(() => { if (asked) setTab(asked); }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = tabs.find((x) => x.key === tab) ?? tabs[0];
  useEffect(() => { onTab?.(active.key); }, [active.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="hy-page">
      <AreaList page title={title || ''} groups={[{ key: 'tabs', items: tabs.map((x) => ({
          key: x.key, label: x.label, active: x.key === active.key, muted: x.disabled,
          onClick: x.disabled ? undefined : () => setTab(x.key) })) }]} />
      <TabPanel fill axis="y" activeKey={active.key} keys={tabs.map((x) => x.key)}>
        {active.render()}
      </TabPanel>
    </div>
  );
}
