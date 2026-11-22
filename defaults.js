/*
 * Starter board. This file is only data — everything you see on the grid is
 * rebuilt from it, and the whole thing can be replaced from the editor.
 */

export const DEFAULT_CONFIG = {
  version: 1,
  title: 'My board',
  columns: 4,
  rowHeight: 10,
  sources: [
    { id: 'cpu', label: 'CPU', kind: 'walk', value: 24, mean: 24, noise: 9, min: 0, max: 100, unit: '%', decimals: 0 },
    { id: 'mem', label: 'Memory', kind: 'walk', value: 41.4, mean: 41.6, noise: 0.6, min: 0, max: 100, unit: '%', decimals: 1 },
    { id: 'temp', label: 'Temperature', kind: 'walk', value: 52, mean: 54, noise: 3, min: 30, max: 95, unit: '°C', decimals: 0 },
    { id: 'net', label: 'Network', kind: 'walk', value: 310, mean: 340, noise: 120, min: 0, max: 940, unit: 'Mb/s', decimals: 0 },
    { id: 'disk', label: 'Disk used', kind: 'walk', value: 68, mean: 69, noise: 0.4, min: 0, max: 100, unit: '%', decimals: 1 },
  ],
  widgets: [
    { id: 'w-clock', type: 'clock', title: 'Clock', icon: 'schedule', span: 1, rows: 1, seconds: true, date: true, style: 'page' },
    { id: 'w-cpu', type: 'chart', title: 'CPU', icon: 'memory', span: 2, rows: 2, source: 'cpu', color: '1', fill: true, axis: true },
    { id: 'w-mem', type: 'gauge', title: 'Memory', icon: 'memory_alt', span: 1, rows: 2, source: 'mem', unit: '', decimals: null, warnAt: 80, critAt: 92 },
    { id: 'w-temp', type: 'stat', title: 'Temperature', icon: 'device_thermostat', span: 1, rows: 1, source: 'temp', unit: '', size: 'md', decimals: 0, warnAt: 70, critAt: 85, note: '' },
    { id: 'w-net', type: 'chart', title: 'Network', icon: 'router', span: 2, rows: 2, source: 'net', color: '2', fill: true, axis: true },
    { id: 'w-disk', type: 'meter', title: 'Disk used', icon: 'hard_drive', span: 2, rows: 1, source: 'disk', unit: '', showValue: true },
    { id: 'w-links', type: 'links', title: 'Quick links', icon: 'apps', span: 2, rows: 1, items: [
      { label: 'GitHub', icon: 'commit', url: 'https://github.com' },
      { label: 'Docs', icon: 'terminal', url: 'https://developer.mozilla.org' },
      { label: 'Status', icon: 'check_circle', url: 'https://www.githubstatus.com' },
    ] },
    { id: 'w-host', type: 'list', title: 'Host', icon: 'desktop_windows', span: 1, rows: 1, items: [
      { key: 'Kernel', value: '6.12.4' },
      { key: 'Uptime', value: '42 days' },
    ] },
    { id: 'w-note', type: 'note', title: 'Note', icon: 'sticky_note_2', span: 1, rows: 1, text: 'Double-click a widget, or enter edit mode, to change it.' },
  ],
};
