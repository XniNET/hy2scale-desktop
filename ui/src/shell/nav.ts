import {
  IconLayoutDashboard, IconWaypoints, IconUsers, IconSplit, IconActivity, IconSettings, IconLayers,
  type IconComponent,
} from '@hy2scale/ui';

// One entry per area: "network" holds the gateways with their node trees,
// "members" the client networks and their members.
export const navIcons: Record<string, IconComponent> = {
  overview: IconLayoutDashboard,
  network: IconWaypoints,
  members: IconUsers,
  rules: IconSplit,
  activity: IconActivity,
  settings: IconSettings,
  pages: IconLayers,
};
export const navPaths: Record<string, string> = {
  overview: '/overview', network: '/network', members: '/members', rules: '/rules',
  activity: '/activity', settings: '/settings',
  // nodes' panels open in the app (shown in the bar only while any is open)
  pages: '/page',
};
export const mainNav = ['overview', 'members', 'network', 'rules', 'activity'];
export const endNav = ['settings'];
