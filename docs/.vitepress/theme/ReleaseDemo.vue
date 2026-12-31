<script setup lang="ts">
import { ref } from 'vue'
import GuideIcon from './GuideIcon.vue'

const steps = [
  ['Edit heading', 'You edit one line in Preview. The club still sees the old heading.'],
  ['Test draft', 'The heading fits on a phone. The checks pass. In Safe Preview, the club still sees the old page.'],
  ['Publish', 'An administrator publishes the checked version. The next visitor sees the new heading. Sign-ups stay in the live database.']
] as const
const index = ref(0)
</script>

<template>
  <figure class="diagram release" aria-label="Simulate a change in Safe Preview">
    <div class="steps">
      <template v-for="([name], i) in steps" :key="name">
        <GuideIcon v-if="i" name="arrow" />
        <button type="button" :aria-pressed="index === i" @click="index = i"><span>{{ i + 1 }}</span>{{ name }}</button>
      </template>
    </div>
    <div class="screens">
      <div v-for="(side, i) in ['Preview', 'Live']" :key="side">
        <div class="screen-label"><GuideIcon :name="i ? 'live' : 'browser'" />{{ side }}</div>
        <div class="screen">
          <div class="chrome" aria-hidden="true"><i /><i /><i /></div>
          <div class="mock">
            <span>Cedar Street Club</span>
            <strong>{{ !i || index === 2 ? 'Pick a shift' : 'Volunteer shifts' }}</strong>
            <span class="shift">Saturday · 9 am</span>
          </div>
        </div>
      </div>
    </div>
    <figcaption aria-live="polite" aria-atomic="true">{{ steps[index][1] }}</figcaption>
  </figure>
</template>

<style scoped>
.release .steps, .screens, .screen-label, .chrome { display: flex; align-items: center; }
.release .steps { justify-content: space-between; padding: 20px 4% 0; gap: 6px; }
.steps > svg { width: 6%; flex-shrink: 0; color: var(--vp-c-text-3); }
.steps button, .screen-label { gap: 7px; font-size: 14px; font-weight: 595; line-height: 1.25; }
.steps button { display: flex; align-items: center; text-align: left; min-height: 44px; }
.steps button span { flex-shrink: 0; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--vp-c-bg); box-shadow: inset 0 0 0 1px var(--vp-c-border); }
.steps button[aria-pressed=true] span { background: var(--vp-c-brand-1); color: var(--vp-button-brand-text); box-shadow: none; }
.steps button[aria-pressed=true], .steps button:hover { color: var(--vp-c-brand-1); }
.screens { align-items: stretch; gap: 4%; padding: 20px 4% 26px; }
.screens > div { flex: 1; display: flex; flex-direction: column; }
.screen-label { margin-bottom: 8px; color: var(--vp-c-text-2); }
.screen-label svg { width: 18px; }
.screen { flex: 1; border: 1px solid var(--vp-c-border); border-radius: 10px; background: var(--vp-c-bg); box-shadow: 0 6px 16px #19262a0a; }
.chrome { gap: 4px; padding: 8px 10px; border-bottom: 1px solid var(--vp-c-divider); }
.chrome i { width: 6px; height: 6px; background: var(--vp-c-border); border-radius: 50%; }
.mock { display: grid; padding: 9% 7%; gap: 9px; font-size: 13px; font-weight: 530; line-height: 1.2; color: var(--vp-c-brand-1); }
.mock strong { font: bold clamp(17px, 4.4cqi, 32px)/1.05 var(--guide-serif); color: var(--vp-c-text-1); letter-spacing: -.035em; }
.mock .shift { color: var(--vp-c-text-2); font-weight: 450; }
.release figcaption { min-height: 90px; }
@container (max-width: 485px) {
  .release .steps { padding: 15px 2% 0; gap: 0; }
  .steps button { flex: 1; padding: 2px; flex-direction: column; align-self: stretch; text-align: center; font-size: 12px; }
  .steps > svg { align-self: flex-start; margin-top: 4px; }
  .screens { padding-block: 14px 18px; }
  .mock { font-size: 11.5px; }
  .release figcaption { min-height: 123px; }
}
</style>
