<script setup lang="ts">
import { ref } from 'vue'
import GuideIcon from './GuideIcon.vue'
const routes = [
  {
    icon: 'browser', action: 'Preview', via: 'App router', code: 'Draft files', store: 'Preview SQLite',
    result: 'You assign a crew in Preview. Reload the draft and the crew is still assigned. Visitors see no change.'
  },
  {
    icon: 'check', action: 'Test draft', via: 'Test runner', code: 'Test copy', store: 'Temporary data',
    result: 'A browser test assigns the crew on a fresh copy. The next run starts over. Your preview assignment survives.'
  },
  {
    icon: 'live', action: 'Live visit', via: 'App router', code: 'Live code', store: 'Live database',
    result: 'A visitor assigns the crew on the published site. Other visitors see the change. Live uses SQLite or PostgreSQL.'
  }
] as const
const current = ref(0)
</script>

<template>
  <figure class="diagram routes" aria-label="Trace a save from the browser to storage">
    <div class="columns" aria-hidden="true"><span>In the browser</span><span>On the server</span><span>Where it saves</span></div>
    <button v-for="(route, i) in routes" type="button" :key="route.action" :aria-pressed="current === i" @click="current = i">
      <span><GuideIcon :name="route.icon" />{{ route.action }}</span>
      <GuideIcon name="arrow" />
      <span><GuideIcon name="server" />{{ route.code }}<small>{{ route.via }}</small></span>
      <GuideIcon name="arrow" />
      <span><GuideIcon name="data" />{{ route.store }}</span>
    </button>
    <figcaption aria-live="polite" aria-atomic="true">{{ routes[current].result }}</figcaption>
  </figure>
</template>

<style scoped>
.routes { --spacing: 15px; }
.routes .columns, .routes button {
  display: grid;
  grid-template-columns: 1fr 6% 1.25fr 6% 1.2fr;
  align-items: center;
  margin-inline: var(--spacing);
  text-align: center;
}
.routes .columns { margin-block: 20px 12px; color: var(--vp-c-text-2); font-size: 13px; font-weight: 500; line-height: 1.25; }
.columns span { grid-column: span 1; }
.columns span:nth-child(2) { grid-column: 3; }
.columns span:last-child { grid-column: 5; }
.routes button {
  width: calc(100% - 2 * var(--spacing));
  margin-bottom: 8px;
  padding-block: 12px;
  font-size: 14px; line-height: 1.25;
  font-weight: 570;
  border-radius: 10px;
  border: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg);
}
.routes button > span { display: grid; justify-items: center; align-content: center; gap: 5px; padding-inline: 3px; }
.routes small { font-size: 12px; font-weight: 450; }
.routes button > svg { justify-self: center; width: 100%; max-width: 38px; height: auto; color: var(--vp-c-text-3); }
.routes button:hover { border-color: var(--vp-c-brand-1); }
.routes button[aria-pressed=true] {
  color: var(--vp-c-brand-2);
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  box-shadow: inset 4px 0 0 var(--vp-c-brand-1);
}
.routes button[aria-pressed=true] > svg { color: inherit; }
.routes figcaption { margin-top: 16px; min-height: 77px; }
@container (max-width: 460px) {
  .routes .columns, .routes button { --spacing: 7px; font-size: 12px; overflow-wrap: normal; }
  .routes button > span { padding-inline: 0; }
  .routes small { font-size: 11px; }
  .routes figcaption { min-height: 125px; }
}
</style>
