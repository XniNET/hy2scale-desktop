package mesh

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"time"

	"github.com/FrankoonG/hy2scale/core/punch"
)

func (plane *relay) publicPunchGatherer(gatherer punch.Gatherer) punch.Gatherer {
	public := plane.manager.publicLanes.Load()
	if public == nil {
		return gatherer
	}
	var mutex sync.Mutex
	sockets := make(map[netip.AddrPort]net.PacketConn, 2)
	gatherer.Listen = func(network string, ip net.IP, port int) (net.PacketConn, error) {
		socket, err := punch.DefaultListen(network, ip, port)
		if err == nil {
			local := socket.LocalAddr().(*net.UDPAddr).AddrPort()
			local = netip.AddrPortFrom(local.Addr().Unmap(), local.Port())
			mutex.Lock()
			sockets[local] = socket
			mutex.Unlock()
		}
		return socket, err
	}
	gatherer.PortMap = func(ctx context.Context, local netip.AddrPort) (netip.AddrPort, func(), error) {
		mutex.Lock()
		socket := sockets[local]
		delete(sockets, local)
		mutex.Unlock()
		if socket == nil {
			return netip.AddrPort{}, nil, errors.New("punch socket unavailable")
		}
		ctx, stop := context.WithCancel(ctx)
		defer stop()
		stopPlane := context.AfterFunc(plane.packets.ctx, stop)
		defer stopPlane()
		changed := public.catalog.Changed()
		go func() {
			select {
			case <-changed:
				stop()
			case <-ctx.Done():
			}
		}()
		for _, endpoint := range public.catalog.ActiveEndpoints() {
			if endpoint.Kind != PublicSTUN || ctx.Err() != nil {
				continue
			}
			started := time.Now()
			mapped, err := discoverPublicMapping(ctx, socket, endpoint.Address, local.Addr().Is4())
			if ctx.Err() != nil {
				break
			}
			if err == nil {
				stamp, latency := time.Now(), time.Since(started).Milliseconds()
				public.catalog.SetHealth(endpoint.ID, &PublicHealth{LastOK: &stamp, LatencyMS: &latency})
				return mapped, func() {}, nil
			}
			public.catalog.SetHealth(endpoint.ID, &PublicHealth{Error: "binding unavailable"})
		}
		return netip.AddrPort{}, nil, errors.New("no public mapping")
	}
	return gatherer
}

func discoverPublicMapping(ctx context.Context, socket net.PacketConn, address string, ipv4 bool) (netip.AddrPort, error) {
	ctx, stop := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer stop()
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		return netip.AddrPort{}, err
	}
	port, err := strconv.ParseUint(portText, 10, 16)
	if err != nil {
		return netip.AddrPort{}, err
	}
	family := "ip6"
	if ipv4 {
		family = "ip4"
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, family, host)
	if err != nil || len(ips) == 0 {
		return netip.AddrPort{}, errors.New("reflector address unavailable")
	}
	return ProbeSTUN(ctx, socket, netip.AddrPortFrom(ips[0], uint16(port)))
}
