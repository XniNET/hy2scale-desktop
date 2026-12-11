import {
  IconLayoutDashboard, IconServer, IconWaypoints, IconSplit, IconArrowLeftRight, IconScrollText, IconWrench, IconSettings,
  type IconComponent,
} from '@hy2scale/ui';

// One entry per area; "network" holds the node tree and the client
// networks' members together.
export const navIcons: Record<string, IconComponent> = {
  overview: IconLayoutDashboard,
  gateways: IconServer,
  network: IconWaypoints,
  rules: IconSplit,
  connections: IconArrowLeftRight,
  logs: IconScrollText,
  tools: IconWrench,
  settings: IconSettings,
};
export const navPaths: Record<string, string> = {
  overview: '/overview', gateways: '/gateways', network: '/network', rules: '/rules',
  connections: '/connections', logs: '/logs', tools: '/tools', settings: '/settings',
};
export const mainNav = ['overview', 'gateways', 'network', 'rules', 'connections', 'logs'];
export const endNav = ['tools', 'settings'];
