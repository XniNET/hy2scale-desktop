import {
  IconLayoutDashboard, IconWaypoints, IconUsers, IconSplit, IconArrowLeftRight, IconScrollText, IconWrench, IconSettings,
  type IconComponent,
} from '@hy2scale/ui';

// One entry per area: "network" holds the gateways with their node trees,
// "members" the client networks and their members.
export const navIcons: Record<string, IconComponent> = {
  overview: IconLayoutDashboard,
  network: IconWaypoints,
  members: IconUsers,
  rules: IconSplit,
  connections: IconArrowLeftRight,
  logs: IconScrollText,
  tools: IconWrench,
  settings: IconSettings,
};
export const navPaths: Record<string, string> = {
  overview: '/overview', network: '/network', members: '/members', rules: '/rules',
  connections: '/connections', logs: '/logs', tools: '/tools', settings: '/settings',
};
export const mainNav = ['overview', 'network', 'members', 'rules', 'connections', 'logs'];
export const endNav = ['tools', 'settings'];
