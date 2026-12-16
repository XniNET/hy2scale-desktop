import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Tabs, TabPanel } from '@hy2scale/ui';
import { AreaList, useLayout } from '@/shell/area';

export interface PageTab {
  key: string;
  label: string;
  disabled?: boolean;
  render: () => ReactNode;
}

/** A page made of sub-pages under a tab strip; panels slide by tab order. */
/** In the console layout the sub-pages are the area panel's items, not a tab strip. */
export default function TabbedPage({ tabs, initial, title, onTab }: {
  tabs: PageTab[]; initial?: string; title?: string;
  /** told the sub-page shown (its own actions belong to the page) */
  onTab?: (key: string) => void;
}) {
  const console_ = useLayout() === 'console';
  // another page may open a given sub-page (state: { tab })
  const location = useLocation();
  const asked = (location.state as { tab?: string } | null)?.tab;
  const [tab, setTab] = useState(asked ?? initial ?? tabs[0].key);
  useEffect(() => { if (asked) setTab(asked); }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = tabs.find((x) => x.key === tab) ?? tabs[0];
  useEffect(() => { onTab?.(active.key); }, [active.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="hy-page">
      {console_
        ? <AreaList page title={title || ''} groups={[{ key: 'tabs', items: tabs.map((x) => ({
          key: x.key, label: x.label, active: x.key === active.key, muted: x.disabled,
          onClick: x.disabled ? undefined : () => setTab(x.key) })) }]} />
        : <Tabs items={tabs} activeKey={active.key} onChange={setTab} />}
      <TabPanel fill axis={console_ ? 'y' : 'x'} activeKey={active.key} keys={tabs.map((x) => x.key)}>
        {active.render()}
      </TabPanel>
    </div>
  );
}
