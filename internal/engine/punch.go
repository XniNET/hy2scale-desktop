package engine

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/FrankoonG/hy2scale/core/proto"
	"github.com/FrankoonG/hy2scale/core/punch"
	"github.com/FrankoonG/hy2scale/core/punch/portmap"
	hyclient "github.com/apernet/hysteria/core/v2/client"
)

func samePunch(a, b *PunchConfig) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Family == b.Family && a.NoPortMap == b.NoPortMap && a.NoBirthday == b.NoBirthday && slices.Equal(a.Signal, b.Signal)
}

func (e *Engine) punchPathAllowed(path []string) error {
	cfg := e.Config()
	seen := make(map[string]bool, len(path))
	for index, name := range path {
		if seen[name] {
			return fmt.Errorf("hop %q repeats", name)
		}
		seen[name] = true
		prefix := strings.Join(path[:index+1], "/")
		if slices.Contains(cfg.DisabledPaths, prefix) {
			return fmt.Errorf("path %q is disabled", prefix)
		}
		if index < len(path)-1 && !slices.Contains(cfg.Nested, prefix) {
			return fmt.Errorf("path %q is not nested-enabled", prefix)
		}
	}
	return nil
}

func (e *Engine) joinPunched(ctx context.Context, gs *gatewayState, tlsCfg hyclient.TLSConfig) (string, error) {
	gateway := gs.cfg
	request := punch.Request{Target: gateway.Name, Family: gateway.Punch.Family, RequireCreds: true}
	pathErr := punch.ErrNoPath
	var credsErr error
	for _, signal := range gateway.Punch.Signal {
		path := strings.Split(signal, "/")
		if path[len(path)-1] != gateway.Name || slices.Contains(path, "") {
			continue
		}
		if err := e.punchPathAllowed(path); err != nil {
			pathErr = fmt.Errorf("%w: %s: %v", punch.ErrNoPath, signal, err)
			continue
		}
		if len(path) > 1 && e.node.IsRestricted(path[0]) {
			if peer, known := e.exit.NodeInfoAt(path); known && peer.Attrs[proto.AttrPunchCreds] == nil {
				credsErr = fmt.Errorf("%w: %s does not advertise punch credentials", punch.ErrNoCreds, signal)
				continue
			}
		}
		request.Signal = append(request.Signal, path)
	}
	if len(request.Signal) == 0 {
		if credsErr != nil {
			return "", credsErr
		}
		return "", pathErr
	}
	call := punch.DialCaller(func(ctx context.Context, path []string) (net.Conn, error) {
		if err := e.punchPathAllowed(path); err != nil {
			return nil, err
		}
		if len(path) == 1 {
			return e.node.DialTCP(ctx, path[0], proto.StreamPunch)
		}
		return e.node.DialVia(ctx, path, proto.StreamPunch)
	})
	gatherer := punch.Gatherer{Call: call, Reflectors: e.punchReflectors(ctx, gateway.Name), Logf: e.opts.Logf}
	if e.opts.Bypass != nil {
		listen := net.ListenConfig{Control: e.opts.Bypass}
		gatherer.Listen = func(network string, _ net.IP, port int) (net.PacketConn, error) {
			return listen.ListenPacket(ctx, network, ":"+strconv.Itoa(port))
		}
	}
	if !gateway.Punch.NoPortMap {
		mapper := portmap.New(portmap.Options{Logf: e.opts.Logf})
		gatherer.PortMap = func(ctx context.Context, local netip.AddrPort) (netip.AddrPort, func(), error) {
			lease, err := mapper.Map(ctx, local, time.Hour)
			if err != nil {
				return netip.AddrPort{}, nil, err
			}
			return lease.External(), func() { lease.Close() }, nil
		}
	}
	initiator := punch.Initiator{Name: e.node.Name(), Gatherer: gatherer,
		Birthday: punch.Birthday{Disable: gateway.Punch.NoBirthday}}
	result, err := initiator.Punch(ctx, request)
	if err != nil {
		return "", err
	}
	if ctx.Err() != nil {
		result.Close()
		return "", ctx.Err()
	}
	addr := result.Addr.String()
	client, err := dialGateway(result.Factory(), result.Addr, gateway.Password, tlsCfg)
	if err != nil {
		result.Close()
		return addr, fmt.Errorf("punch login: %w", err)
	}
	defer result.Release()
	e.setStatus(gs, func(s *GatewayStatus) { s.Punched = true })
	defer e.setStatus(gs, func(s *GatewayStatus) { s.Punched = false })
	_, err = e.attachGateway(ctx, gs, client, addr)
	return addr, err
}

func (e *Engine) punchReflectors(ctx context.Context, target string) []punch.Reflector {
	var reflectors []punch.Reflector
	e.mu.Lock()
	for _, gateway := range e.Config().Gateways {
		state := e.gateways[gateway.Name]
		if gateway.Name == target || state == nil || !state.st.Connected {
			continue
		}
		name := state.st.Actual
		if name == "" {
			name = gateway.Name
		}
		if name != target && e.node.HasPeer(name) && len(state.cfg.Addrs) > 0 {
			reflectors = append(reflectors, punch.Reflector{Name: name, Path: []string{name}, Addrs: state.cfg.Addrs})
		}
	}
	e.mu.Unlock()
	for index := range reflectors {
		var addrs []string
		for _, address := range reflectors[index].Addrs {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				continue
			}
			port = firstPort(port) // a hopping gateway reflects on its first port
			if _, err := netip.ParseAddr(host); err == nil {
				addrs = append(addrs, net.JoinHostPort(host, port))
				continue
			}
			ips, err := e.res.lookup(ctx, host)
			if err == nil {
				for _, ip := range ips {
					addrs = append(addrs, net.JoinHostPort(ip.String(), port))
				}
			}
		}
		reflectors[index].Addrs = addrs
	}
	return reflectors
}

// watchPunch retries punched gateways at once when the device's interface
// or public addresses change, instead of waiting out their backoff.
func (e *Engine) watchPunch(ctx context.Context) {
	w := punch.Watch{
		Gatherer: punch.Gatherer{Logf: e.opts.Logf},
		ReflectorsFor: func() []punch.Reflector {
			// no public checks while no gateway punches
			for _, g := range e.Config().Gateways {
				if g.Punch != nil && !g.Disabled {
					return e.punchReflectors(ctx, "")
				}
			}
			return nil
		},
		OnChange: func(what string) {
			e.logf("punch: %s changed", what)
			e.mu.Lock()
			for _, gs := range e.gateways {
				if gs.cfg.Punch != nil && !gs.st.Connected {
					select {
					case gs.wake <- struct{}{}:
					default:
					}
				}
			}
			e.mu.Unlock()
		},
	}
	if e.opts.Bypass != nil {
		listen := net.ListenConfig{Control: e.opts.Bypass}
		w.Listen = func(network string, _ net.IP, port int) (net.PacketConn, error) {
			return listen.ListenPacket(ctx, network, ":"+strconv.Itoa(port))
		}
	}
	w.Call = punch.DialCaller(func(ctx context.Context, path []string) (net.Conn, error) {
		return e.node.DialTCP(ctx, path[0], proto.StreamPunch)
	})
	w.Run(ctx)
}
