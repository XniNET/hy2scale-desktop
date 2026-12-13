package geostore

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"
)

// Places is the tree of places in the city database (countries, their
// first-level subdivisions, the cities of each), for choosing a place in a
// rule. The database has no codes below the country, so a region or a city
// is known by its English name, as rules match them. Building it walks
// the whole database (about half a minute), so it is built once per
// database build in the background and kept beside the database.

// Names of a place by language (en always present).
type Names map[string]string

// placeLangs are the languages kept: the UI's.
var placeLangs = []string{"en", "zh-CN", "ko"}

type placeRegion struct {
	Names  Names            `json:"n"`
	Cities map[string]Names `json:"c"`
}

type placeCountry struct {
	Names   Names                   `json:"n"`
	Regions map[string]*placeRegion `json:"r"`
}

type placesFile struct {
	Build     string                   `json:"build"` // the city database's build and type
	Countries map[string]*placeCountry `json:"countries"`
}

// Place is one entry of a list: Key is what a rule stores (a country code,
// or an English name), Name is shown.
type Place struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

// PlacesAnswer is GET /v1/geoip/places: State none (no city database),
// building, or ready with the list asked for.
type PlacesAnswer struct {
	State string  `json:"state"`
	Items []Place `json:"items"`
}

// PlaceStates.
const (
	PlacesNone     = "none"
	PlacesBuilding = "building"
	PlacesReady    = "ready"
)

type placesState struct {
	mu      sync.Mutex
	tree    *placesFile
	cancel  context.CancelFunc
	done    chan struct{}
	pending bool // a build is running
}

func (s *Store) placesPath() string { return filepath.Join(s.dir, "places.json.gz") }

// stopPlaces stops a running build and waits until it has closed the
// database file (Windows cannot replace a mapped file).
func (s *Store) stopPlaces() {
	p := &s.places
	p.mu.Lock()
	cancel, done := p.cancel, p.done
	p.cancel, p.done = nil, nil
	p.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

// refreshPlaces follows the city database: its tree from the kept file
// when that matches the database, else a new build in the background;
// none without the database.
func (s *Store) refreshPlaces() {
	s.stopPlaces()
	p := &s.places
	in, ok := s.cityInfo()
	if !ok {
		p.mu.Lock()
		p.tree, p.pending = nil, false
		p.mu.Unlock()
		return
	}
	build := in.Type + " " + in.Build
	if t := s.readPlaces(); t != nil && t.Build == build {
		p.mu.Lock()
		p.tree, p.pending = t, false
		p.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	p.mu.Lock()
	p.tree, p.pending, p.cancel, p.done = nil, true, cancel, done
	p.mu.Unlock()
	go func() {
		defer close(done)
		t0 := time.Now()
		t, err := buildPlaces(ctx, s.Path(KindCity), build)
		p.mu.Lock()
		defer p.mu.Unlock()
		if err != nil {
			if !errors.Is(err, context.Canceled) {
				log.Printf("[geostore] places: %v", err)
				p.pending = false
			}
			return
		}
		p.tree, p.pending = t, false
		log.Printf("[geostore] places: %d countries in %s", len(t.Countries), time.Since(t0).Round(time.Second))
		s.writePlaces(t)
	}()
}

func (s *Store) cityInfo() (DBInfo, bool) {
	for _, d := range s.set.Infos() {
		if d.Kind == KindCity {
			return dbInfo(d, ""), true
		}
	}
	return DBInfo{}, false
}

type cityRecord struct {
	Country struct {
		ISO   string            `maxminddb:"iso_code"`
		Names map[string]string `maxminddb:"names"`
	} `maxminddb:"country"`
	Subdivisions []struct {
		Names map[string]string `maxminddb:"names"`
	} `maxminddb:"subdivisions"`
	City struct {
		Names map[string]string `maxminddb:"names"`
	} `maxminddb:"city"`
}

func keep(all map[string]string) Names {
	n := Names{}
	for _, l := range placeLangs {
		if v := strings.TrimSpace(all[l]); v != "" {
			n[l] = v
		}
	}
	return n
}

func buildPlaces(ctx context.Context, path, build string) (*placesFile, error) {
	r, err := maxminddb.Open(path)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	t := &placesFile{Build: build, Countries: map[string]*placeCountry{}}
	i := 0
	// networks share records: each record is read once
	seen := map[uintptr]struct{}{}
	for res := range r.Networks() {
		if i++; i%4096 == 0 && ctx.Err() != nil {
			return nil, ctx.Err()
		}
		off := res.Offset()
		if _, ok := seen[off]; ok {
			continue
		}
		seen[off] = struct{}{}
		var v cityRecord
		if res.Decode(&v) != nil {
			continue
		}
		cc := strings.ToUpper(v.Country.ISO)
		if cc == "" {
			continue
		}
		c := t.Countries[cc]
		if c == nil {
			c = &placeCountry{Names: keep(v.Country.Names), Regions: map[string]*placeRegion{}}
			t.Countries[cc] = c
		}
		if len(v.Subdivisions) == 0 {
			continue
		}
		sub := keep(v.Subdivisions[0].Names)
		rk := sub["en"]
		if rk == "" || strings.Contains(rk, "/") {
			continue
		}
		reg := c.Regions[rk]
		if reg == nil {
			reg = &placeRegion{Names: sub, Cities: map[string]Names{}}
			c.Regions[rk] = reg
		}
		city := keep(v.City.Names)
		if ck := city["en"]; ck != "" && !strings.Contains(ck, "/") && reg.Cities[ck] == nil {
			reg.Cities[ck] = city
		}
	}
	return t, ctx.Err()
}

func (s *Store) readPlaces() *placesFile {
	f, err := os.Open(s.placesPath())
	if err != nil {
		return nil
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return nil
	}
	var t placesFile
	if json.NewDecoder(z).Decode(&t) != nil {
		return nil
	}
	return &t
}

func (s *Store) writePlaces(t *placesFile) {
	tmp := s.placesPath() + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return
	}
	z := gzip.NewWriter(f)
	err = json.NewEncoder(z).Encode(t)
	if cerr := z.Close(); err == nil {
		err = cerr
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return
	}
	if err := os.Rename(tmp, s.placesPath()); err != nil {
		os.Remove(tmp)
	}
}

// nameIn is a place's name in lang (an API language: en, zh, ko), else
// its English name.
func nameIn(n Names, lang string) string {
	if v := n[DBLang(lang)]; v != "" {
		return v
	}
	return n["en"]
}

// Places lists the countries (country empty), a country's regions (region
// empty) or a region's cities, named in lang and sorted by that name.
func (s *Store) Places(country, region, lang string) PlacesAnswer {
	p := &s.places
	p.mu.Lock()
	t, pending := p.tree, p.pending
	p.mu.Unlock()
	switch {
	case t != nil:
	case pending:
		return PlacesAnswer{State: PlacesBuilding, Items: []Place{}}
	default:
		return PlacesAnswer{State: PlacesNone, Items: []Place{}}
	}
	items := []Place{}
	switch {
	case country == "":
		for cc, c := range t.Countries {
			items = append(items, Place{Key: cc, Name: nameIn(c.Names, lang)})
		}
	case region == "":
		if c := t.Countries[strings.ToUpper(country)]; c != nil {
			for k, r := range c.Regions {
				items = append(items, Place{Key: k, Name: nameIn(r.Names, lang)})
			}
		}
	default:
		if c := t.Countries[strings.ToUpper(country)]; c != nil {
			if r := c.Regions[region]; r != nil {
				for k, n := range r.Cities {
					items = append(items, Place{Key: k, Name: nameIn(n, lang)})
				}
			}
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return PlacesAnswer{State: PlacesReady, Items: items}
}
