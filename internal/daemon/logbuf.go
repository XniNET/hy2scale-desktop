package daemon

import (
	"bytes"
	"strings"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/api"
)

// LogBuf keeps the daemon's recent log lines for the control API and
// hands new ones to subscribers. It is an io.Writer for the log package.
type LogBuf struct {
	mu        sync.Mutex
	seq       uint64
	ring      []api.LogEntry // oldest first, at most logMax
	ringBytes int
	subs      map[chan api.LogEntry]struct{}
	part      []byte // bounded prefix of an unfinished line
	truncated bool
}

const (
	logMax      = 2000
	logMaxBytes = 2 << 20
	logLineMax  = 16 << 10
	logMarker   = " [truncated]"
)

// NewLogBuf returns an empty log buffer.
func NewLogBuf() *LogBuf { return &LogBuf{subs: map[chan api.LogEntry]struct{}{}} }

func (b *LogBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for rest := p; len(rest) != 0; {
		line, next, complete := bytes.Cut(rest, []byte{'\n'})
		keep := min(len(line), logLineMax-len(b.part))
		b.part = append(b.part, line[:keep]...)
		b.truncated = b.truncated || keep < len(line)
		if !complete {
			break
		}
		if b.truncated {
			b.part = append(b.part[:logLineMax-len(logMarker)], logMarker...)
		}
		if len(bytes.TrimSpace(b.part)) != 0 {
			b.addLocked(string(b.part))
		}
		b.part = b.part[:0]
		b.truncated = false
		rest = next
	}
	return len(p), nil
}

// addLocked parses a line written with log's default flags
// ("2006/01/02 15:04:05 msg") into an entry.
func (b *LogBuf) addLocked(line string) {
	e := api.LogEntry{Time: time.Now()}
	if len(line) > 20 && line[4] == '/' && line[7] == '/' && line[10] == ' ' && line[13] == ':' {
		if t, err := time.ParseInLocation("2006/01/02 15:04:05", line[:19], time.Local); err == nil {
			e.Time = t
		}
		line = line[20:]
	}
	if strings.HasPrefix(line, "[") {
		if i := strings.IndexByte(line, ']'); i > 1 && i < 24 {
			e.Source = strings.Clone(line[1:i])
			line = strings.TrimSpace(line[i+1:])
		}
	}
	e.Msg = strings.Clone(line)
	e.Level = levelOf(line)
	b.seq++
	e.Seq = b.seq
	size := len(e.Msg) + len(e.Source)
	drop := 0
	for len(b.ring)-drop >= logMax || b.ringBytes+size > logMaxBytes {
		old := b.ring[drop]
		b.ringBytes -= len(old.Msg) + len(old.Source)
		drop++
	}
	if drop != 0 {
		n := copy(b.ring, b.ring[drop:])
		clear(b.ring[n:])
		b.ring = b.ring[:n]
	}
	b.ring = append(b.ring, e)
	b.ringBytes += size
	for ch := range b.subs {
		select {
		case ch <- e:
		default: // a slow reader misses lines; it can fetch them again
		}
	}
}

// levelOf guesses a line's level from its words (the code logs plain
// messages without levels).
func levelOf(msg string) string {
	m := strings.ToLower(msg)
	switch {
	case strings.Contains(m, "panic"), strings.Contains(m, "fatal"):
		return "error"
	case strings.Contains(m, "error"), strings.Contains(m, "fail"), strings.Contains(m, "refused"),
		strings.Contains(m, "cannot"), strings.Contains(m, "denied"), strings.Contains(m, "timeout"),
		strings.Contains(m, "repaired"):
		return "warn"
	}
	return "info"
}

// After lists the entries with a sequence number above seq.
func (b *LogBuf) After(seq uint64) []api.LogEntry {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := []api.LogEntry{}
	for _, e := range b.ring {
		if e.Seq > seq {
			out = append(out, e)
		}
	}
	return out
}

// Subscribe returns a channel of new entries; cancel ends it.
func (b *LogBuf) Subscribe() (ch chan api.LogEntry, cancel func()) {
	ch = make(chan api.LogEntry, 16)
	b.mu.Lock()
	b.subs[ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		delete(b.subs, ch)
		b.mu.Unlock()
	}
}
