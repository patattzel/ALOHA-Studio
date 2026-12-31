<script setup lang="ts">
const paths = {
  layout: 'M3 4h18v16H3zM3 9h18M10 9v11',
  edit: 'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4M13 20h8',
  check: 'M3 4h18v16H3zM3 8h18M8 14l3 3 5-6',
  live: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  files: 'M3 6h7l2 3h9v11H3zM6 3h6l2 3h5',
  inspect: 'M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0M14.5 14.5L21 21',
  copy: 'M8 8h13v13H8zM4 16H3V3h13v1',
  key: 'M13 10a5 5 0 1 1 2 2l-3 3H9v3H6v3H3v-5l10-6zM18 6v1',
  compare: 'M9 3H3v18h6M15 3h6v18h-6M12 2v20M6 9h2M16 14h2',
  lock: 'M4 10h16v11H4zM7 10V7a5 5 0 0 1 10 0v3M12 14v3',
  message: 'M3 4h18v13H10l-6 4v-4H3zM8 9h8M8 12h5',
  page: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h5',
  data: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h1M6 17h1',
  browser: 'M3 4h18v16H3zM3 9h18M6 6.5h.5M9 6.5h.5',
  arrow: 'M2 12h19M15 6l6 6-6 6',
  next: 'M9 5l7 7-7 7',
}
defineProps<{ name: keyof typeof paths }>()
</script>

<template>
  <svg class="guide-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
