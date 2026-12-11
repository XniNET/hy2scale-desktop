import {
  IconLayoutDashboard, IconWaypoints, IconSplit, IconArrowLeftRight, IconScrollText, IconWrench, IconSettings,
  type IconComponent,
} from '@hy2scale/ui';

// One entry per area; "network" holds the gateways with their node trees
// and the client networks' members.
export const navIcons: Record<string, IconComponent> = {
  overview: IconLayoutDashboard,
  network: IconWaypoints,
  rules: IconSplit,
  connections: IconArrowLeftRight,
  logs: IconScrollText,
  tools: IconWrench,
  settings: IconSettings,
};
export const navPaths: Record<string, string> = {
  overview: '/overview', network: '/network', rules: '/rules',
  connections: '/connections', logs: '/logs', tools: '/tools', settings: '/settings',
};
export const mainNav = ['overview', 'network', 'rules', 'connections', 'logs'];
export const endNav = ['tools', 'settings'];
