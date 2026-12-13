import { useTranslation } from 'react-i18next';
import { useQueries, useQuery } from '@tanstack/react-query';
import { MultiSelect } from '@hy2scale/ui';
import { getGeoPlaces } from '@/api';
import { CountryFlag } from '@/components/geo/CountryFlag';

const uniq = (xs: string[]) => [...new Set(xs)];

/**
 * The places of a country/region condition as three choices: countries,
 * then regions of the countries chosen, then cities of the regions chosen
 * (each list flat across what is chosen above it, and shown once that
 * has a choice). What is left unchosen below stands for all of it, so the
 * values are, for each country, the country ("CN"), its chosen regions
 * ("CN/Guangdong"), or their chosen cities ("CN/Guangdong/Guangzhou"),
 * in the GeoIP database's English names.
 */
export function PlacePicker({ values, onChange, fallback }: {
  values: string[];
  onChange: (v: string[]) => void;
  /** shown when there is no city database to choose from */
  fallback: React.ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const parts = values.map((v) => v.split('/').map((p) => p.trim()));
  const countries = uniq(parts.map((p) => p[0].toUpperCase()).filter(Boolean));
  const regions = uniq(parts.filter((p) => p.length >= 2 && p[1]).map((p) => `${p[0].toUpperCase()}/${p[1]}`));
  const cities = uniq(parts.filter((p) => p.length >= 3 && p[2]).map((p) => `${p[0].toUpperCase()}/${p[1]}/${p[2]}`));

  const all = useQuery({
    queryKey: ['geo-places', '', '', lang], queryFn: () => getGeoPlaces('', '', lang),
    staleTime: 10 * 60_000,
    refetchInterval: (q) => (q.state.data?.state === 'building' ? 2000 : false),
  });
  const regionLists = useQueries({
    queries: countries.map((cc) => ({
      queryKey: ['geo-places', cc, '', lang], queryFn: () => getGeoPlaces(cc, '', lang), staleTime: 10 * 60_000,
    })),
  });
  const cityLists = useQueries({
    queries: regions.map((r) => {
      const [cc, region] = r.split('/');
      return { queryKey: ['geo-places', cc, region, lang], queryFn: () => getGeoPlaces(cc, region, lang), staleTime: 10 * 60_000 };
    }),
  });

  if (all.data?.state === 'none') return <>{fallback}</>;
  if (!all.data || all.data.state === 'building') return <div className="place-wait">{t('policy.place.building')}</div>;

  // values back from the three choices: the deepest choice of each branch
  const emit = (cs: string[], rs: string[], ys: string[]) => {
    const out: string[] = [];
    for (const cc of cs) {
      const rsOf = rs.filter((r) => r.startsWith(`${cc}/`));
      if (!rsOf.length) { out.push(cc); continue; }
      for (const r of rsOf) {
        const ysOf = ys.filter((y) => y.startsWith(`${r}/`));
        out.push(...(ysOf.length ? ysOf : [r]));
      }
    }
    onChange(out);
  };

  const countryName = new Map(all.data.items.map((c) => [c.key, c.name]));
  const countryOptions = all.data.items.map((c) => ({ value: c.key, label: c.name, detail: c.key, icon: <CountryFlag code={c.key} /> }));
  // a stored name the database no longer has still shows as it is
  const keepMissing = <T extends { value: string }>(opts: T[], chosen: string[], make: (v: string) => T) =>
    [...chosen.filter((v) => !opts.some((o) => o.value === v)).map(make), ...opts];

  const regionOptions = keepMissing(countries.flatMap((cc, i) => (regionLists[i]?.data?.items || []).map((r) => ({
    value: `${cc}/${r.key}`, label: r.name,
    detail: countries.length > 1 ? countryName.get(cc) ?? cc : undefined,
    icon: countries.length > 1 ? <CountryFlag code={cc} /> : undefined,
  }))), regions, (v) => ({ value: v, label: v.split('/')[1], detail: undefined, icon: undefined }));
  const regionName = new Map(regionOptions.map((o) => [o.value, o.label]));
  const cityOptions = keepMissing(regions.flatMap((r, i) => (cityLists[i]?.data?.items || []).map((c) => ({
    value: `${r}/${c.key}`, label: c.name,
    detail: regions.length > 1 ? regionName.get(r) : undefined,
  }))), cities, (v) => ({ value: v, label: v.split('/')[2], detail: undefined }));

  return (
    <div className="place-pick" data-testid="place-pick">
      <MultiSelect testId="place-country" options={countryOptions} value={countries}
        placeholder={t('policy.place.country')}
        onChange={(cs) => emit(cs, regions.filter((r) => cs.includes(r.split('/')[0])), cities)} />
      {countries.length > 0 && (
        <MultiSelect className="place-more" testId="place-region" options={regionOptions} value={regions}
          placeholder={t('policy.place.allRegions')}
          onChange={(rs) => emit(countries, rs, cities.filter((y) => rs.some((r) => y.startsWith(`${r}/`))))} />
      )}
      {regions.length > 0 && (
        <MultiSelect className="place-more" testId="place-city" options={cityOptions} value={cities}
          placeholder={t('policy.place.allCities')}
          onChange={(ys) => emit(countries, regions, ys)} />
      )}
    </div>
  );
}
