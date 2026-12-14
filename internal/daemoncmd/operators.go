package daemoncmd

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// The operators file lists, one per line, the accounts that may use the
// control socket besides the system (Windows SIDs, macOS user IDs). It
// sits beside the configuration, writable by administrators only; the
// user interface passes its own account to install and allow.
const operatorsName = "operators"

func operatorsPath(cfg string) string { return filepath.Join(filepath.Dir(cfg), operatorsName) }

// loadOperators reads the file; a missing file is an empty list.
func loadOperators(path string) ([]string, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var ids []string
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		id := strings.TrimSpace(sc.Text())
		if id == "" || strings.HasPrefix(id, "#") {
			continue
		}
		if err := checkOperator(id); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		ids = append(ids, id)
	}
	return ids, sc.Err()
}

// addOperators merges ids into the list (without repeats).
func addOperators(list []string, ids ...string) []string {
	for _, id := range ids {
		dup := false
		for _, have := range list {
			if strings.EqualFold(have, id) {
				dup = true
				break
			}
		}
		if !dup {
			list = append(list, id)
		}
	}
	return list
}

func formatOperators(ids []string) []byte {
	var b bytes.Buffer
	b.WriteString("# Accounts allowed to use the hy2scale control socket.\n")
	for _, id := range ids {
		b.WriteString(id + "\n")
	}
	return b.Bytes()
}

// operatorFlags collects repeated -operator flags.
type operatorFlags []string

func (o *operatorFlags) String() string { return strings.Join(*o, ",") }
func (o *operatorFlags) Set(v string) error {
	if err := checkOperator(v); err != nil {
		return err
	}
	*o = append(*o, v)
	return nil
}

// uninstallOptions: purge deletes the configuration and data too, and
// the user's own data folders named (the app's window keeps its settings
// there).
type uninstallOptions struct {
	purge    bool
	userData []string
	keep     uint32 // a process of the app left running (the uninstall window)
}

// listFlags collects a repeated flag's values as they are.
type listFlags []string

func (l *listFlags) String() string     { return strings.Join(*l, ",") }
func (l *listFlags) Set(v string) error { *l = append(*l, v); return nil }
