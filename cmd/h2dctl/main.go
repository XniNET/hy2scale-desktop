// h2dctl talks to a running hy2scaled over its control socket.
//
//	h2dctl [-socket path] COMMAND
//
//	status | system | tree | config | capture | traffic   print as JSON
//	connect | disconnect                                  switch capture
//	reload FILE.yaml                                      apply a configuration
//	flows [close ID|all]                                  list or close flows
//	logs [-f]                                             print (and follow) the log
//	explain HOST [PORT] [tcp|udp|icmp]                    how a flow would go
//	retry GATEWAY                                         reconnect now
//	flush-dns                                             clear the system DNS cache
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strconv"

	"github.com/xninets/hy2scale-desktop/internal/api"
	"github.com/xninets/hy2scale-desktop/internal/ipc"
	"go.yaml.in/yaml/v3"
)

func main() {
	sock := flag.String("socket", ipc.DefaultPath(), "control socket")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, ipc.NewClient(*sock), flag.Args()); err != nil {
		fmt.Fprintln(os.Stderr, "h2dctl:", err)
		os.Exit(1)
	}
}

func print(v any) {
	b, _ := json.MarshalIndent(v, "", "  ")
	fmt.Println(string(b))
}

const usage = "usage: h2dctl status | system | tree | config | capture | traffic | connect | disconnect | reload FILE.yaml | flows [close ID|all] | logs [-f] | explain HOST [PORT] [NET] | retry GATEWAY | flush-dns"

func run(ctx context.Context, c *ipc.Client, args []string) error {
	if len(args) == 0 {
		return fmt.Errorf(usage)
	}
	do := func(method, path string, in any) error {
		var v any
		if err := c.Do(ctx, method, path, in, &v); err != nil {
			return err
		}
		if v != nil {
			print(v)
		}
		return nil
	}
	switch args[0] {
	case "status", "system", "tree", "capture", "traffic":
		return do(http.MethodGet, "/v1/"+args[0], nil)
	case "config":
		var doc api.ConfigDoc
		if err := c.Do(ctx, http.MethodGet, "/v1/config", nil, &doc); err != nil {
			return err
		}
		var v any
		json.Unmarshal(doc.Config, &v)
		b, _ := yaml.Marshal(v)
		fmt.Printf("# %s (revision %s)\n%s", doc.Path, doc.Revision, b)
		return nil
	case "connect", "disconnect":
		return do(http.MethodPost, "/v1/"+args[0], nil)
	case "reload":
		if len(args) != 2 {
			return fmt.Errorf("usage: h2dctl reload FILE.yaml")
		}
		raw, err := os.ReadFile(args[1])
		if err != nil {
			return err
		}
		var v any
		if err := yaml.Unmarshal(raw, &v); err != nil {
			return err
		}
		body, err := json.Marshal(v)
		if err != nil {
			return err
		}
		return c.Do(ctx, http.MethodPut, "/v1/config", api.ConfigPut{Config: body}, nil)
	case "flows":
		switch {
		case len(args) == 1:
			return do(http.MethodGet, "/v1/flows", nil)
		case len(args) == 3 && args[1] == "close" && args[2] == "all":
			return do(http.MethodDelete, "/v1/flows", nil)
		case len(args) == 3 && args[1] == "close":
			return do(http.MethodDelete, "/v1/flows/"+args[2], nil)
		}
		return fmt.Errorf("usage: h2dctl flows [close ID|all]")
	case "logs":
		var entries []api.LogEntry
		if err := c.Do(ctx, http.MethodGet, "/v1/logs", nil, &entries); err != nil {
			return err
		}
		for _, e := range entries {
			printLog(e)
		}
		if len(args) > 1 && args[1] == "-f" {
			err := c.Events(ctx, "/v1/events", func(line []byte) {
				var ev struct {
					Type string       `json:"type"`
					Data api.LogEntry `json:"data"`
				}
				if json.Unmarshal(line, &ev) == nil && ev.Type == "log" {
					printLog(ev.Data)
				}
			})
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		return nil
	case "explain":
		if len(args) < 2 {
			return fmt.Errorf("usage: h2dctl explain HOST [PORT] [tcp|udp|icmp]")
		}
		x := api.Explain{Host: args[1], Port: 443}
		if len(args) > 2 {
			p, err := strconv.ParseUint(args[2], 10, 16)
			if err != nil {
				return fmt.Errorf("port: %w", err)
			}
			x.Port = uint16(p)
		}
		if len(args) > 3 {
			x.Net = args[3]
		}
		return do(http.MethodPost, "/v1/explain", x)
	case "retry":
		if len(args) != 2 {
			return fmt.Errorf("usage: h2dctl retry GATEWAY")
		}
		return c.Do(ctx, http.MethodPost, "/v1/gateways/"+args[1]+"/retry", nil, nil)
	case "flush-dns":
		return c.Do(ctx, http.MethodPost, "/v1/dns/flush", nil, nil)
	}
	return fmt.Errorf("unknown command %q\n%s", args[0], usage)
}

func printLog(e api.LogEntry) {
	src := ""
	if e.Source != "" {
		src = "[" + e.Source + "] "
	}
	fmt.Printf("%s %-5s %s%s\n", e.Time.Format("15:04:05"), e.Level, src, e.Msg)
}
