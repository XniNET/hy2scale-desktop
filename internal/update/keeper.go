package update

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

// Channels: stable releases only, or pre-releases too (whichever is newer).
const (
	Stable = "stable"
	Pre    = "pre"
)

// States of Status.
const (
	StateIdle        = "idle"        // nothing newer known
	StateAvailable   = "available"   // Release can be downloaded
	StateDownloading = "downloading" // Done of Release.Size
	StateReady       = "ready"       // downloaded and checked
)

// Error codes of Status.
const (
	ErrUnreachable = "unreachable" // no address answered
	ErrInvalid     = "invalid"     // answers, but none signed by us
	ErrDownload    = "download"    // no address delivered the package
	ErrDisk        = "disk"        // it could not be written
)

// Settings are the user's choices. Channel "" follows the installed
// version: a pre-release gets pre-releases.
type Settings struct {
	Channel string `yaml:"channel,omitempty" json:"channel,omitempty"`
	// Off: no scheduled checks.
	Off bool `yaml:"off,omitempty" json:"off,omitempty"`
}

// Release is the newer version on offer.
type Release struct {
	Version   string `json:"version"`
	Published string `json:"published,omitempty"`
	Size      int64  `json:"size"`
	Page      string `json:"page"`
}

// Status is what the front end shows.
type Status struct {
	Current  string   `json:"current"`
	Channel  string   `json:"channel"`
	Auto     bool     `json:"auto"`
	State    string   `json:"state"`
	Checking bool     `json:"checking"`
	Release  *Release `json:"release,omitempty"`
	Done     int64    `json:"done,omitempty"`
	// Error is a code, of the last check or download.
	Error string `json:"error,omitempty"`
	// LastCheck: the last check that got an answer (RFC 3339, "" never).
	LastCheck string `json:"last_check,omitempty"`
}

// Options of a Keeper. Raw and Release give the GitHub addresses to try;
// Report (optional) learns how each did.
type Options struct {
	Version, UserAgent string
	// Dir keeps the downloaded package; only administrators may write it.
	Dir          string
	Settings     Settings
	Save         func(Settings) error
	Client       *http.Client
	Raw, Release func() []string
	Report       func(use, address string, took time.Duration, err error)
	Logf         func(format string, args ...any)
}

// Timing.
const (
	bootDelay     = 45 * time.Second // and up to as much again
	checkEvery    = 12 * time.Hour
	retryEvery    = time.Hour
	checkTimeout  = 20 * time.Second
	probeTimeout  = 10 * time.Second
	probeSize     = 256 << 10
	stallTimeout  = 20 * time.Second
	manifestFile  = "release.json"
	partSuffix    = ".part"
	downloadTries = 2 // rounds over the addresses
)

// Keeper keeps the client up to date: it checks on schedule and downloads
// when asked.
type Keeper struct {
	o        Options
	platform string
	wake     chan struct{}

	checking sync.Mutex // one check at a time
	mu       sync.Mutex
	set      Settings
	state    string
	busy     bool // a check runs
	latest   *Manifest
	envelope []byte // latest's file
	done     int64
	err      string
	last     time.Time
	cancel   context.CancelFunc // of the download
}

// New returns a Keeper that has taken up what an earlier run downloaded.
func New(o Options) *Keeper {
	if o.Client == nil {
		o.Client = http.DefaultClient
	}
	if o.Logf == nil {
		o.Logf = log.Printf
	}
	if o.Report == nil {
		o.Report = func(string, string, time.Duration, error) {}
	}
	if ExtraFeed != "" {
		only := func() []string { return []string{ExtraFeed} }
		o.Raw, o.Release = only, only
	}
	k := &Keeper{o: o, platform: runtime.GOOS + "-" + runtime.GOARCH, wake: make(chan struct{}, 1), set: o.Settings, state: StateIdle}
	k.restore()
	return k
}

func (k *Keeper) channelLocked() string {
	switch k.set.Channel {
	case Stable, Pre:
		return k.set.Channel
	}
	if IsPre(k.o.Version) {
		return Pre
	}
	return Stable
}

// Status is the state now.
func (k *Keeper) Status() Status {
	k.mu.Lock()
	defer k.mu.Unlock()
	s := Status{Current: k.o.Version, Channel: k.channelLocked(), Auto: !k.set.Off, State: k.state, Checking: k.busy, Error: k.err}
	if k.state != StateIdle && k.latest != nil {
		s.Release = &Release{Version: k.latest.Version, Published: k.latest.Published, Size: k.latest.Files[k.platform].Size,
			Page: "https://github.com/" + Repo + "/releases/tag/" + k.latest.Tag}
	}
	if k.state == StateDownloading {
		s.Done = k.done
	}
	if !k.last.IsZero() {
		s.LastCheck = k.last.UTC().Format(time.RFC3339)
	}
	return s
}

// Set changes the channel ("" keeps it) or the scheduled checks (nil keeps
// them). Another channel, or checks switched on, are checked at once.
func (k *Keeper) Set(channel string, auto *bool) error {
	switch channel {
	case "", Stable, Pre:
	default:
		return fmt.Errorf("unknown channel %q", channel)
	}
	k.mu.Lock()
	next, before := k.set, k.channelLocked()
	if channel != "" {
		next.Channel = channel
	}
	if auto != nil {
		next.Off = !*auto
	}
	if k.o.Save != nil {
		if err := k.o.Save(next); err != nil {
			k.mu.Unlock()
			return err
		}
	}
	on := k.set.Off && !next.Off
	k.set = next
	changed := k.channelLocked() != before
	if k.channelLocked() == Stable && k.latest != nil && IsPre(k.latest.Version) {
		// a pre-release found, downloading or downloaded is not wanted now
		if k.cancel != nil {
			k.cancel()
		}
		os.Remove(filepath.Join(k.o.Dir, manifestFile))
		k.state, k.latest, k.envelope, k.err = StateIdle, nil, nil, ""
	}
	off := next.Off
	k.mu.Unlock()
	if on || changed && !off {
		select {
		case k.wake <- struct{}{}:
		default:
		}
	}
	return nil
}

// Run checks on schedule until ctx ends.
func (k *Keeper) Run(ctx context.Context) {
	wait := bootDelay + rand.N(bootDelay)
	for {
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			k.Cancel()
			return
		case <-t.C:
		case <-k.wake:
			t.Stop()
		}
		k.mu.Lock()
		off := k.set.Off
		if k.o.Dir != "" && k.state == StateIdle {
			k.clean() // the program installed last was still in use at the start
		}
		k.mu.Unlock()
		wait = checkEvery + rand.N(checkEvery/10)
		if !off && k.Check(ctx) != nil {
			wait = retryEvery
		}
	}
}

// answer is one address's.
type answer struct {
	m        *Manifest // nil: nothing published on this channel
	envelope []byte
	err      error
}

// Check asks every address for the channel's manifest and takes the newest
// valid one (a mirror's cache may be hours behind).
func (k *Keeper) Check(ctx context.Context) error {
	k.checking.Lock()
	defer k.checking.Unlock()
	k.mu.Lock()
	k.busy = true
	channel := k.channelLocked()
	k.mu.Unlock()
	addresses := k.o.Raw()
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	answers := make(chan answer, len(addresses))
	for _, a := range addresses {
		go func() { answers <- k.ask(ctx, a, channel) }()
	}
	var best answer
	got, invalid := false, false
	for range addresses {
		a := <-answers
		switch {
		case errors.Is(a.err, errInvalid):
			invalid = true
		case a.err == nil:
			got = true
			if a.m != nil && (best.m == nil || Newer(a.m.Version, best.m.Version)) {
				best = a
			}
		}
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	k.busy = false
	if channel != k.channelLocked() {
		return nil // changed meanwhile: checked again
	}
	if !got {
		k.err = ErrUnreachable
		if invalid {
			k.err = ErrInvalid
		}
		return errors.New(k.err)
	}
	k.last = time.Now()
	if k.err == ErrUnreachable || k.err == ErrInvalid {
		k.err = ""
	}
	m := best.m
	if m == nil || !Newer(m.Version, k.o.Version) || m.Files[k.platform].Name == "" {
		return nil
	}
	if k.latest != nil && !Newer(m.Version, k.latest.Version) {
		return nil // the one on offer, downloading or ready
	}
	if k.state == StateDownloading {
		return nil // offered once that one is done
	}
	k.o.Logf("[update] %s is available", m.Version)
	k.state, k.latest, k.envelope, k.err = StateAvailable, m, best.envelope, ""
	return nil
}

func (k *Keeper) ask(ctx context.Context, address, channel string) answer {
	start := time.Now()
	b, status, err := k.get(ctx, rawURL(address, channel+".json"), maxManifest)
	if status == http.StatusNotFound {
		return answer{} // no release on this channel yet
	}
	k.o.Report("raw", address, time.Since(start), err)
	if err != nil {
		return answer{err: err}
	}
	m, err := Open(b)
	if err != nil || channel == Stable && IsPre(m.Version) {
		return answer{err: errInvalid}
	}
	return answer{m: m, envelope: b}
}

func (k *Keeper) request(ctx context.Context, target, rng string) (*http.Response, error) {
	if target == "" {
		return nil, errors.New("invalid address")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", k.o.UserAgent)
	if rng != "" {
		req.Header.Set("Range", rng)
	}
	return k.o.Client.Do(req)
}

func (k *Keeper) get(ctx context.Context, target string, limit int64) ([]byte, int, error) {
	resp, err := k.request(ctx, target, "")
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, resp.StatusCode, fmt.Errorf("status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = errors.New("too large")
	}
	return b, resp.StatusCode, err
}

// Download starts downloading the release on offer; the state follows it.
func (k *Keeper) Download(ctx context.Context) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	switch k.state {
	case StateDownloading, StateReady:
		return nil
	case StateAvailable:
	default:
		return errors.New("no update available")
	}
	if k.o.Dir == "" {
		return errors.New("no place for the download")
	}
	ctx, k.cancel = context.WithCancel(ctx)
	k.state, k.done, k.err = StateDownloading, 0, ""
	go k.download(ctx, k.cancel, k.latest, k.envelope)
	return nil
}

// Cancel stops a download (what it has stays for the next one).
func (k *Keeper) Cancel() {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.cancel != nil {
		k.cancel()
	}
}

func (k *Keeper) download(ctx context.Context, cancel context.CancelFunc, m *Manifest, envelope []byte) {
	defer cancel()
	f := m.Files[k.platform]
	code := k.fetch(ctx, m, f)
	if code == "" {
		if err := errors.Join(os.Rename(k.path(f)+partSuffix, k.path(f)),
			os.WriteFile(filepath.Join(k.o.Dir, manifestFile), envelope, 0o644)); err != nil {
			k.o.Logf("[update] %v", err)
			code = ErrDisk
		}
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.latest != m { // no longer wanted (Set)
		if code == "" {
			os.Remove(filepath.Join(k.o.Dir, manifestFile))
		}
		return
	}
	k.cancel = nil
	switch {
	case code == "":
		k.state = StateReady
		k.o.Logf("[update] %s downloaded", m.Version)
	case ctx.Err() != nil:
		k.state = StateAvailable
	default:
		k.state, k.err = StateAvailable, code
		k.o.Logf("[update] %s not downloaded: %s", m.Version, code)
	}
}

func (k *Keeper) path(f File) string { return filepath.Join(k.o.Dir, f.Name) }

// fetch downloads f to its .part file, resuming across addresses; "" or an
// error code.
func (k *Keeper) fetch(ctx context.Context, m *Manifest, f File) string {
	if err := os.MkdirAll(k.o.Dir, 0o755); err != nil {
		k.o.Logf("[update] %v", err)
		return ErrDisk
	}
	k.clean(f.Name, f.Name+partSuffix)
	part := k.path(f) + partSuffix
	addresses := k.rank(ctx, m, f)
	// after a wrong file (whose bytes were wrong is not known once addresses
	// are mixed) each starts over
	resume := true
	for range downloadTries {
		for _, a := range addresses {
			if ctx.Err() != nil {
				return ErrDownload
			}
			if !resume {
				os.Remove(part)
			}
			start := time.Now()
			err := k.fetchFrom(ctx, packageURL(a, m.Tag, f.Name), part, f.Size)
			var disk *os.PathError
			if errors.As(err, &disk) {
				k.o.Logf("[update] %v", err)
				return ErrDisk
			}
			if err == nil {
				if err = f.matches(part); err != nil {
					resume = false
					os.Remove(part)
				}
			}
			if ctx.Err() == nil {
				k.o.Report("release", a, time.Since(start), err)
			}
			if err == nil {
				return ""
			}
			k.o.Logf("[update] %s: %v", a, err)
		}
	}
	return ErrDownload
}

// rank orders the addresses by how fast each delivers the first bytes of f
// now; those that do not come last.
func (k *Keeper) rank(ctx context.Context, m *Manifest, f File) []string {
	addresses := k.o.Release()
	took := make([]time.Duration, len(addresses))
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	var wg sync.WaitGroup
	for i, a := range addresses {
		wg.Go(func() {
			start := time.Now()
			took[i] = time.Hour
			resp, err := k.request(ctx, packageURL(a, m.Tag, f.Name), fmt.Sprintf("bytes=0-%d", probeSize-1))
			if err != nil {
				return
			}
			defer resp.Body.Close()
			want := min(probeSize, f.Size)
			if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
				return
			}
			if n, _ := io.Copy(io.Discard, io.LimitReader(resp.Body, want)); n == want {
				took[i] = time.Since(start)
			}
		})
	}
	wg.Wait()
	order := make([]int, len(addresses))
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(a, b int) int { return int(min(1, max(-1, took[a]-took[b]))) })
	out := make([]string, len(order))
	for i, j := range order {
		out[i] = addresses[j]
	}
	return out
}

// fetchFrom continues part from target up to size bytes. A failure of the
// file itself is an *os.PathError.
func (k *Keeper) fetchFrom(ctx context.Context, target, part string, size int64) error {
	out, err := os.OpenFile(part, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	defer out.Close()
	at, err := out.Seek(0, io.SeekEnd)
	if err != nil {
		return err
	}
	if at > size {
		at = 0
	}
	if at == size {
		return nil
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stalled := time.AfterFunc(stallTimeout, cancel)
	defer stalled.Stop()
	rng := ""
	if at > 0 {
		rng = fmt.Sprintf("bytes=%d-", at)
	}
	resp, err := k.request(ctx, target, rng)
	if err != nil {
		return stripPath(err)
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusPartialContent && strings.HasPrefix(resp.Header.Get("Content-Range"), fmt.Sprintf("bytes %d-", at)):
	case resp.StatusCode == http.StatusOK:
		at = 0
	default:
		return fmt.Errorf("status %d", resp.StatusCode)
	}
	if err := out.Truncate(at); err != nil {
		return err
	}
	if _, err := out.Seek(at, io.SeekStart); err != nil {
		return err
	}
	buf := make([]byte, 64<<10)
	for at < size {
		n, err := resp.Body.Read(buf[:min(int64(len(buf)), size-at)])
		if n > 0 {
			stalled.Reset(stallTimeout)
			if _, err := out.Write(buf[:n]); err != nil {
				return err
			}
			at += int64(n)
			k.mu.Lock()
			k.done = at
			k.mu.Unlock()
		}
		if err != nil && at < size {
			if errors.Is(err, io.EOF) {
				err = io.ErrUnexpectedEOF
			}
			return stripPath(err)
		}
	}
	return out.Close()
}

// stripPath: a network failure is never taken for one of the file.
func stripPath(err error) error { return errors.New(err.Error()) }

// clean removes everything in Dir but keep.
func (k *Keeper) clean(keep ...string) {
	entries, err := os.ReadDir(k.o.Dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !slices.Contains(keep, e.Name()) {
			os.RemoveAll(filepath.Join(k.o.Dir, e.Name())) // one still in use goes at a later start
		}
	}
}

// restore takes up a package downloaded before; one that is not newer (it
// has been installed) or not whole is removed.
func (k *Keeper) restore() {
	if k.o.Dir == "" {
		return
	}
	m, path, b, err := load(k.o.Dir, k.platform)
	if err != nil || !Newer(m.Version, k.o.Version) {
		k.clean()
		return
	}
	k.clean(filepath.Base(path), manifestFile)
	k.state, k.latest, k.envelope = StateReady, m, b
}

func load(dir, platform string) (m *Manifest, path string, envelope []byte, err error) {
	envelope, err = os.ReadFile(filepath.Join(dir, manifestFile))
	if err != nil {
		return nil, "", nil, err
	}
	if m, err = Open(envelope); err != nil {
		return nil, "", nil, err
	}
	f, ok := m.Files[platform]
	if !ok {
		return nil, "", nil, errInvalid
	}
	path = filepath.Join(dir, f.Name)
	return m, path, envelope, f.matches(path)
}

// Ready checks the downloaded package in dir once more, the signature
// included, and returns its version and path.
func Ready(dir, current string) (version, path string, err error) {
	m, path, _, err := load(dir, runtime.GOOS+"-"+runtime.GOARCH)
	if err != nil {
		return "", "", err
	}
	if !Newer(m.Version, current) {
		return "", "", errors.New("the downloaded version is not newer")
	}
	return m.Version, path, nil
}

// Package is the downloaded package, checked again. One that no longer
// matches is dropped: it can be downloaded anew.
func (k *Keeper) Package() (version, path string, err error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.state != StateReady {
		return "", "", errors.New("no update downloaded")
	}
	if version, path, err = Ready(k.o.Dir, k.o.Version); err != nil {
		k.state, k.err = StateAvailable, ErrDownload
	}
	return version, path, err
}
