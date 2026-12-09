<template>
  <svg
    class="app-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    :fill="icon.fill ? 'currentColor' : 'none'"
    :stroke="icon.fill ? 'none' : 'currentColor'"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(d, i) in icon.paths" :key="i" :d="d" />
  </svg>
</template>

<script setup lang="ts">
/**
 * Inline SVG icon set (24×24 grid, stroke based) so the app has no icon-font dependency.
 */
import { computed } from 'vue';

interface IconDef {
  paths: string[];
  fill?: boolean;
}

/** Circle as a path. */
const c = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
/** Ellipse as a path. */
const e = (cx: number, cy: number, rx: number, ry: number) =>
  `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
/** Rounded rectangle as a path. */
const r = (x: number, y: number, w: number, h: number, rad: number) =>
  `M${x + rad} ${y}h${w - 2 * rad}a${rad} ${rad} 0 0 1 ${rad} ${rad}v${h - 2 * rad}a${rad} ${rad} 0 0 1 ${-rad} ${rad}` +
  `h${-(w - 2 * rad)}a${rad} ${rad} 0 0 1 ${-rad} ${-rad}v${-(h - 2 * rad)}a${rad} ${rad} 0 0 1 ${rad} ${-rad}z`;

const ICONS: Record<string, IconDef> = {
  database: { paths: [e(12, 5, 8, 3), 'M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5', 'M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3'] },
  globe: { paths: [c(12, 12, 9), 'M3 12h18', 'M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18'] },
  send: { paths: ['M22 2 11 13', 'M22 2 15 22l-4-9-9-4z'] },
  plus: { paths: ['M12 5v14', 'M5 12h14'] },
  refresh: { paths: ['M21 12a9 9 0 1 1-2.64-6.36L21 8', 'M21 3v5h-5'] },
  trash: { paths: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'] },
  edit: { paths: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z'] },
  play: { paths: ['M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z'], fill: true },
  stop: { paths: [r(6, 6, 12, 12, 2)], fill: true },
  x: { paths: ['M18 6 6 18', 'M6 6l12 12'] },
  'chevron-right': { paths: ['M9 6l6 6-6 6'] },
  'chevron-down': { paths: ['M6 9l6 6 6-6'] },
  'chevron-left': { paths: ['M15 18l-6-6 6-6'] },
  'chevrons-left': { paths: ['M11 17l-5-5 5-5', 'M18 17l-5-5 5-5'] },
  'chevrons-right': { paths: ['M13 17l5-5-5-5', 'M6 17l5-5-5-5'] },
  table: { paths: [r(3, 4, 18, 16, 2), 'M3 10h18', 'M3 15h18', 'M9 10v10'] },
  view: { paths: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', c(12, 12, 3)] },
  key: { paths: [c(7.5, 15.5, 4.5), 'M10.7 12.3 20 3', 'M16 7l3 3', 'M18.5 4.5l2 2'] },
  save: { paths: ['M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M7 3v5h8', 'M7 21v-7h10v7'] },
  folder: { paths: ['M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'] },
  file: { paths: ['M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M14 2v6h6'] },
  plug: { paths: ['M9 2v5', 'M15 2v5', 'M6 7h12v4a6 6 0 0 1-12 0z', 'M12 17v5'] },
  power: { paths: ['M12 2v9', 'M5.64 6.64a9 9 0 1 0 12.72 0'] },
  copy: { paths: [r(9, 9, 12, 12, 2), 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'] },
  terminal: { paths: ['M4 17l6-5-6-5', 'M12 19h8'] },
  shield: { paths: ['M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z'] },
  columns: { paths: [r(3, 4, 18, 16, 2), 'M9 4v16', 'M15 4v16'] },
  search: { paths: [c(11, 11, 7), 'M21 21l-4.35-4.35'] },
  check: { paths: ['M20 6 9 17l-5-5'] },
  alert: { paths: [c(12, 12, 9), 'M12 8v5', 'M12 16h.01'] },
  undo: { paths: ['M9 14 4 9l5-5', 'M4 9h11a5 5 0 0 1 0 10h-3'] },
  more: { paths: [c(5, 12, 1.6), c(12, 12, 1.6), c(19, 12, 1.6)], fill: true },
  null: { paths: [c(12, 12, 8), 'M6.5 17.5 17.5 6.5'] },
  'sort-asc': { paths: ['M12 19V5', 'M6 11l6-6 6 6'] },
  'sort-desc': { paths: ['M12 5v14', 'M18 13l-6 6-6-6'] },
  sparkles: { paths: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z'] },
  sliders: { paths: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'] },
  info: { paths: [c(12, 12, 9), 'M12 11v5', 'M12 8h.01'] },
  clock: { paths: [c(12, 12, 9), 'M12 7v5l3 2'] },
  download: { paths: ['M12 3v12', 'M7 10l5 5 5-5', 'M5 21h14'] },
  lock: { paths: [r(4, 11, 16, 10, 2), 'M8 11V7a4 4 0 0 1 8 0v4'] },
  code: { paths: ['M16 18l6-6-6-6', 'M8 6l-6 6 6 6'] },
  server: { paths: [r(3, 3, 18, 8, 2), r(3, 13, 18, 8, 2), 'M7 7h.01', 'M7 17h.01', 'M11 7h6', 'M11 17h6'] },
  history: { paths: ['M3 12a9 9 0 1 0 2.64-6.36L3 8', 'M3 3v5h5', 'M12 7v5l3 2'] },
  'panel-right': { paths: [r(3, 4, 18, 16, 2), 'M15 4v16'] },
};

const props = withDefaults(
  defineProps<{
    name: string;
    size?: number;
    strokeWidth?: number;
  }>(),
  { size: 16, strokeWidth: 1.8 },
);

const icon = computed<IconDef>(() => ICONS[props.name] ?? ICONS.info);
</script>

<style scoped>
.app-icon {
  flex: none;
  display: inline-block;
  vertical-align: middle;
}
</style>
