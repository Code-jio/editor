<script setup lang="ts">
defineProps<{
  name:
    | 'cube'
    | 'plus'
    | 'chevron-down'
    | 'queue'
    | 'download'
    | 'undo'
    | 'redo'
    | 'move'
    | 'rotate'
    | 'scale'
    | 'reset'
    | 'trash'
    | 'clear'
    | 'fit'
    | 'focus'
}>()

const paths = {
  cube: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9M8 5.25l8 4.5',
  plus: 'M12 5v14M5 12h14',
  'chevron-down': 'm6 9 6 6 6-6',
  queue: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  download: 'M12 3v12m-4-4 4 4 4-4M5 15v5h14v-5',
  undo: 'm8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12',
  redo: 'm16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  rotate: 'M4 10a8 8 0 1 1 1.6 7M4 4v6h6',
  scale: 'M14 3h7v7M21 3l-9 9M10 7H3v14h14v-7',
  reset: 'M4 10a8 8 0 1 1 1.6 7M4 4v6h6M12 8v5l3 2',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  clear: 'm9 4 11 11-6 6H9L3 15 14 4M7 11l10 10M14 21h7',
  fit: 'M9 3H3v6M15 3h6v6M3 15v6h6M21 15v6h-6M8 8h8v8H8V8Z',
  focus: 'M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5M12 8v8M8 12h8',
}
</script>

<template>
  <svg
    class="editor-icon"
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="paths[name]" />
  </svg>
</template>

<style scoped>
.editor-icon {
  display: block;
  flex: 0 0 auto;
}
</style>
