import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Card, IconCopy, IconDownload, IconTrash, MenuCheck, Pager, SegmentedControl, Select, boolCodec, toast, useStoredState,
  type SegmentedItem,
} from '@hy2scale/ui';
import { clearLogs, useLive } from '@/store/live';
import ResponsiveActions from '@/components/ResponsiveActions';
import { copyToClipboard } from '@/utils/clipboard';
import { downloadBlob } from '@/utils/download';
import { dayOf, fmtDay, fmtTime, highlight, stamp, toText, tsOf, mergeRepeats, type LogRow } from '@/components/logs/logUtils';
import { AreaList, useLayout } from '@/shell/area';
import { usePageActions } from '@/store/barActions';
import { usePageSearch } from '@/store/searchScope';

type Level = 'all' | 'info' | 'warn' | 'error';

const WRAP_KEY = 'hy-logs-wrap';
const SIZE_KEY = 'hy-logs-page-size';
const PAGE_SIZES = [100, 200, 500, 1000];
/** The store keeps this many lines; once full, earlier ones are gone. */
const KEPT = 2000;

export default function LogsPage() {
  const { t } = useTranslation();
  const live = useLive((s) => s.logs);
  const name = useLive((s) => s.status?.name) || 'hy2scale';

  const [level, setLevel] = useState<Level>('all');
  const [src, setSrc] = useState('');
  const [query, setQuery] = useState('');
  const [wrap, setWrap] = useStoredState(WRAP_KEY, true, boolCodec);
  const viewRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [follow, setFollow] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [pageSize, setPageSize] = useStoredState(SIZE_KEY, 200);
  // null = the newest page, which follows new lines
  const [page, setPage] = useState<number | null>(null);

  // lines that arrive while the view is scrolled up are counted
  const lastSeq = useRef(live.length ? live[live.length - 1].seq : 0);
  useEffect(() => {
    const last = live.length ? live[live.length - 1].seq : 0;
    if (last > lastSeq.current) {
      if (!atBottom.current) {
        let n = 0;
        for (let i = live.length - 1; i >= 0 && live[i].seq > lastSeq.current; i--) n++;
        setUnseen((u) => u + n);
      }
      lastSeq.current = last;
    }
  }, [live]);

  const counts = useMemo(() => {
    let info = 0, warn = 0, error = 0;
    for (const e of live) { if (e.level === 'error') error++; else if (e.level === 'warn') warn++; else info++; }
    return { all: live.length, info, warn, error };
  }, [live]);
  const sources = useMemo(() => [...new Set(live.map((e) => e.source).filter(Boolean))].sort(), [live]);
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => live.filter((e) =>
    (level === 'all' || e.level === level)
    && (!src || e.source === src)
    && (!q || e.msg.toLowerCase().includes(q) || e.source.toLowerCase().includes(q))), [live, level, src, q]);

  // Pages run oldest to newest; the newest page is shown by default.
  const size = PAGE_SIZES.includes(pageSize) ? pageSize : 200;
  const merged = useMemo(() => mergeRepeats(shown), [shown]);
  const pages = Math.max(1, Math.ceil(merged.length / size));
  const curPage = page === null ? pages : Math.min(page, pages);
  const onLastPage = curPage === pages;
  const pageRows = merged.slice((curPage - 1) * size, curPage * size);
  // a new filter starts again on the newest lines
  useEffect(() => { setPage(null); }, [level, src, q, size]);
  const goPage = (p: number) => {
    setPage(p >= pages ? null : p);
    atBottom.current = p >= pages;
    setFollow(p >= pages);
    if (p >= pages) setUnseen(0);
  };

  // Stay pinned to the newest line unless the user scrolled up.
  useLayoutEffect(() => {
    const el = viewRef.current;
    if (el && follow && onLastPage) el.scrollTop = el.scrollHeight;
  }, [pageRows, follow, wrap, onLastPage]);
  // another page opens at its top
  useLayoutEffect(() => {
    const el = viewRef.current;
    if (el && !onLastPage) el.scrollTop = 0;
  }, [curPage, onLastPage]);

  const onScroll = () => {
    const el = viewRef.current;
    if (!el) return;
    const bottom = onLastPage && el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    atBottom.current = bottom;
    if (bottom !== follow) setFollow(bottom);
    if (bottom) setUnseen(0);
  };
  const toLatest = () => {
    setPage(null);
    const el = viewRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setFollow(true);
    setUnseen(0);
  };

  const clear = () => { clearLogs(); setUnseen(0); setPage(null); };
  const copy = async () => {
    if (await copyToClipboard(toText(pageRows))) toast.success(t('app.copied'));
  };
  const exportLog = () => {
    void downloadBlob(new Blob([toText(shown)], { type: 'text/plain;charset=utf-8' }), `${name}-${stamp()}.log`, [{ name: 'Log', pattern: '*.log' }])
      .catch((e) => toast.error(String((e as Error).message || e)));
  };

  const levelTabs: SegmentedItem<Level>[] = [
    { key: 'all', label: t('logs.all'), count: counts.all },
    { key: 'info', label: t('logs.lvl.info'), count: counts.info },
    { key: 'warn', label: t('logs.lvl.warn'), count: counts.warn, tone: 'warn' },
    { key: 'error', label: t('logs.lvl.error'), count: counts.error, tone: 'danger' },
  ];

  const truncatedHead = live.length >= KEPT;

  let prevDay = '';
  const rows: ReactNode[] = [];
  for (const e of pageRows) {
    const ms = tsOf(e);
    const day = dayOf(ms);
    if (day !== prevDay) {
      rows.push(<div key={`d${e.seq}`} className="log-day">{fmtDay(ms)}</div>);
      prevDay = day;
    }
    rows.push(<LogLine key={e.seq} e={e} q={q} label={t(`logs.lvl.${e.level}`)} />);
  }

  // console layout: the sources beside the page pick the source filter
  const console_ = useLayout() === 'console';
  const srcCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of live) m.set(e.source, (m.get(e.source) || 0) + 1);
    return m;
  }, [live]);
  const panel = (
    <AreaList title={t('logs.sources')} count={sources.length}
      groups={[{ key: 'src', items: [
        { key: '', label: t('logs.allSources'), meta: String(live.length), active: !src, onClick: () => setSrc('') },
        ...sources.map((s) => ({ key: s, label: s, meta: String(srcCount.get(s) || 0), active: src === s, onClick: () => setSrc(src === s ? '' : s) })),
      ] }]} />
  );

  // the title bar's search filters the log as you type
  usePageSearch({
    page: 'logs', label: t('nav.logs'), query, setQuery,
    results: (s) => (s ? shown.slice(0, 20) : []).map((e, i) => ({
      key: `${tsOf(e)}:${i}`, label: e.msg, sub: `${e.source} · ${fmtTime(tsOf(e))}`, run: () => {},
    })),
  });
  // the page's own actions in the title bar
  usePageActions('logs', [
    { key: 'copy', icon: <IconCopy size={16} />, label: t('logs.copy'), disabled: !pageRows.length, onClick: copy, testId: 'logs-copy' },
    { key: 'export', icon: <IconDownload size={16} />, label: t('logs.export'), disabled: !shown.length, onClick: exportLog, testId: 'logs-export' },
    { key: 'clear', icon: <IconTrash size={16} />, label: t('logs.clear'), danger: true, disabled: !live.length, onClick: clear, testId: 'logs-clear' },
  ]);
  return (
    <div className="hy-page logs-page">
      {panel}
      <Card
        className="logs-card"
        title={t('nav.logs')}
        count={merged.length}
        noPadding
        actions={
          <ResponsiveActions
            more={<MenuCheck checked={wrap} onChange={setWrap} testId="logs-wrap">{t('logs.wrap')}</MenuCheck>}
          >
            <SegmentedControl size="sm" items={levelTabs} value={level} onChange={setLevel} />
            {!console_ && <Select
              className="logs-src-select"
              value={src}
              onChange={(e) => setSrc(e.target.value)}
              options={[{ value: '', label: t('logs.allSources') }, ...sources.map((s) => ({ value: s, label: s }))]}
            />}
          </ResponsiveActions>
        }
      >
        <div className="logs-body">
          <div ref={viewRef} className={clsx('logs-view', wrap && 'wrap')} onScroll={onScroll} data-testid="logs-view">
            {truncatedHead && curPage === 1 && <div className="log-note">{t('logs.olderDropped')}</div>}
            {!shown.length && <div className="log-note">{live.length ? t('app.noResults') : t('logs.empty')}</div>}
            {rows}
          </div>
          {(!follow || !onLastPage) && (
            <button type="button" className="logs-latest" onClick={toLatest} data-testid="logs-latest">
              {unseen > 0 ? t('logs.newLines', { count: unseen }) : t('logs.latest')}
            </button>
          )}
        </div>
        <Pager total={merged.length} size={size} onSize={setPageSize} sizes={PAGE_SIZES}
          pager={{ page: curPage, pages, setPage: goPage }} />
      </Card>
    </div>
  );
}

function LogLine({ e, q, label }: { e: LogRow; q: string; label: string }) {
  const ms = tsOf(e);
  return (
    <div className={clsx('log-row', e.level)}>
      <span className="log-time" title={`${fmtDay(ms)} ${fmtTime(ms)}`}>{fmtTime(ms)}</span>
      <span className={clsx('log-lvl', e.level)}>{label}</span>
      <span className="log-src">{e.source}</span>
      <span className="log-msg">{highlight(e.msg, q)}{e.count > 1 && <span className="log-count">×{e.count}</span>}</span>
    </div>
  );
}
