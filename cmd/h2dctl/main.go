// h2dctl talks to a running hy2scaled over its control socket.
//
//	h2dctl [-socket path] status | tree | config | reload FILE.yaml
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/xninets/hy2scale-desktop/internal/ipc"
	"go.yaml.in/yaml/v3"
)

func main() {
	sock := flag.String("socket", ipc.DefaultPath(), "control socket")
	flag.Parse()
	if err := run(ipc.NewClient(*sock), flag.Args()); err != nil {
		fmt.Fprintln(os.Stderr, "h2dctl:", err)
		os.Exit(1)
	}
}

func run(c *ipc.Client, args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: h2dctl status | tree | config | reload FILE.yaml")
	}
	switch args[0] {
	case "status", "tree", "config":
		var v any
		if err := c.Get("/v1/"+args[0], &v); err != nil {
			return err
		}
		b, _ := json.MarshalIndent(v, "", "  ")
		fmt.Println(string(b))
		return nil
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
		return c.PutConfig(body)
	}
	return fmt.Errorf("unknown command %q", args[0])
}
