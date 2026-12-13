import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { IconPlus, IconX, Select } from '@hy2scale/ui';
import { getGeoPlaces } from '@/api';

/**
 * Places of a country/region condition, one box each: the country on the
 * first line, then its region, then the region's city; each line opens
 * once the one above is chosen, and stands for all of it until narrowed.
 * A value is "CC", "CC/Region" or "CC/Region/City" (English names, as the
 * GeoIP database has them).
 */
export function PlacePicker({ values, onChange, fallback }: {
  values: string[];
  onChange: (v: string[]) => void;
  /** shown when there is no city database to choose from */
  fallback: React.ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { data: countries } = useQuery({
    queryKey: ['geo-places', '', '', lang], queryFn: () => getGeoPlaces('', '', lang),
    staleTime: 10 * 60_000,
    refetchInterval: (q) => (q.state.data?.state === 'building' ? 2000 : false),
  });

  // rows being edited (a new one has no country yet and is not a value)
  const next = useRef(1);
  // (none yet: one empty box to start from)
  const seed = (vs: string[]) => (vs.length ? vs : ['']).map((v) => ({ id: next.current++, v }));
  const [rows, setRows] = useState(() => seed(values));
  const emitted = useRef(values.join('\n'));
  useEffect(() => { // values changed from outside (config view, undo)
    const joined = values.join('\n');
    if (joined !== emitted.current) {
      emitted.current = joined;
      setRows(seed(values));
    }
  }, [values]);
  const commit = (list: { id: number; v: string }[]) => {
    setRows(list);
    const out = list.map((r) => r.v).filter(Boolean);
    emitted.current = out.join('\n');
    onChange(out);
  };

  if (countries?.state === 'none') return <>{fallback}</>;
  if (!countries || countries.state === 'building') {
    return <div className="place-wait">{t('policy.place.building')}</div>;
  }
  const countryOptions = countries.items.map((c) => ({ value: c.key, label: c.name, detail: c.key }));
  return (
    <div className="place-list" data-testid="place-list">
      {rows.map((r, i) => (
        <PlaceBox key={r.id} value={r.v} lang={lang} countries={countryOptions}
          onChange={(v) => commit(rows.map((x, j) => (j === i ? { ...x, v } : x)))}
          onRemove={() => commit(rows.filter((_, j) => j !== i))} />
      ))}
      <button type="button" className="place-add" data-testid="place-add"
        onClick={() => setRows([...rows, { id: next.current++, v: '' }])}>
        <IconPlus size={13} /><span>{t('policy.place.add')}</span>
      </button>
    </div>
  );
}

function PlaceBox({ value, lang, countries, onChange, onRemove }: {
  value: string; lang: string;
  countries: { value: string; label: string; detail: string }[];
  onChange: (v: string) => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [cc = '', region = '', city = ''] = value.split('/');
  const regions = useQuery({
    queryKey: ['geo-places', cc, '', lang], queryFn: () => getGeoPlaces(cc, '', lang),
    enabled: !!cc, staleTime: 10 * 60_000,
  });
  const cities = useQuery({
    queryKey: ['geo-places', cc, region, lang], queryFn: () => getGeoPlaces(cc, region, lang),
    enabled: !!cc && !!region, staleTime: 10 * 60_000,
  });
  const all = { value: '', label: t('policy.place.all') };
  // a stored name the database no longer has still shows as it is
  const withCurrent = (items: { key: string; name: string }[] | undefined, cur: string) => {
    const opts = (items || []).map((x) => ({ value: x.key, label: x.name, detail: x.name !== x.key ? x.key : undefined }));
    return cur && !opts.some((o) => o.value === cur) ? [{ value: cur, label: cur }, ...opts] : opts;
  };
  const join = (...parts: string[]) => parts.filter(Boolean).join('/');
  return (
    <div className="place-box" data-testid="place-box">
      <Select searchable searchPlaceholder={t('policy.place.search')} testId="place-country"
        value={cc} placeholder={t('policy.place.country')} options={countries}
        onChange={(e) => onChange(e.target.value)} />
      <Select searchable searchPlaceholder={t('policy.place.search')} testId="place-region"
        value={region} disabled={!cc} options={[all, ...withCurrent(regions.data?.items, region)]}
        onChange={(e) => onChange(join(cc, e.target.value))} />
      <Select searchable searchPlaceholder={t('policy.place.search')} testId="place-city"
        value={city} disabled={!region} options={[all, ...withCurrent(cities.data?.items, city)]}
        onChange={(e) => onChange(join(cc, region, e.target.value))} />
      <button type="button" className="place-x" aria-label={t('app.delete')} title={t('app.delete')} onClick={onRemove}>
        <IconX size={13} />
      </button>
    </div>
  );
}
