<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { withBase } from 'vitepress'
import GuideIcon from './GuideIcon.vue'

const guides = {
  first: [
    ['layout', 'Template', 'Choose Volunteer Club Schedule. Use Only Me to keep the planner private.'],
    ['edit', 'Edit', 'In Safe Preview, change one heading and look at it on a phone.'],
    ['check', 'Test draft', 'Open the report. If the new heading clips, shorten it and test again.'],
    ['live', 'Publish', 'An administrator can publish the checked draft. Only Me still limits who can visit.']
  ],
  migration: [
    ['files', 'URL or ZIP', 'Use a public URL or a ZIP you own. Keep credentials out of the source.'],
    ['inspect', 'Inspect', 'Check which pages, forms and images Studio found.'],
    ['page', 'Brief', 'Keep the original design or tell the agent what to change. Name the actions that must work.'],
    ['layout', 'Draft', 'Open the rebuilt pages in Preview. The original site stays online.'],
    ['check', 'Verify', 'Submit a test form, reload and check the saved result. Fix any failures before publishing from History.']
  ],
  checks: [
    ['lock', 'Hold live', 'Choose Hold live version in History to keep the current code online while you work.'],
    ['check', 'Test draft', 'Studio tests a fixed copy. Browser actions use disposable data.'],
    ['compare', 'Compare', 'Open View report. Compare the same page and screen width in Live and Draft.'],
    ['live', 'Publish', 'If a check fails, fix the draft and test again. Publish & hold keeps the chosen version online.']
  ],
  isolate: [
    ['copy', 'Copy draft', 'The guest gets a temporary project copy. Changes here stay separate until you apply them.'],
    ['key', 'Sign in', 'Review the allowed destinations. Sign in to your provider inside the guest.'],
    ['compare', 'Review', 'Open Review changes. Compare each proposed file with the working draft.'],
    ['edit', 'Apply', 'Apply the changes to the draft in Safe Preview, then run Test draft.']
  ],
  research: [
    ['message', 'Question', 'Ask for a specific fact and say who will read the result.'],
    ['inspect', 'Sources', 'Choose the public pages the agent should use.'],
    ['check', 'Citations', 'Open each cited source and check that it supports the claim.'],
    ['page', 'Draft', 'Choose an article to preview it on the blog. A research report can stay in Studio.']
  ]
} as const
const choices = [
  ['Linux with Docker', 'Docker Compose', 'Local password', '/docker.html'],
  ['Ubuntu 24.04', 'Native service', 'Local password', '/vps.html'],
  ['Cloudron 10+', 'Community App', 'Cloudron login', '#cloudron']
]
const props = defineProps<{name: keyof typeof guides | 'hosting'}>()
const steps = computed(() => props.name === 'hosting' ? [] : guides[props.name])
const current = ref(0)
watch(() => props.name, () => { current.value = 0 })
</script>

<template>
  <figure v-if="name === 'hosting'" class="diagram choices" aria-label="Follow your server to its installation guide">
    <a v-for="[server, method, login, href] in choices" :key="href" :href="href.startsWith('#') ? href : withBase(href)">
      <span>{{ server }}</span>
      <GuideIcon name="arrow" />
      <span class="method">{{ method }}<small>{{ login }}</small></span>
      <GuideIcon name="next" />
    </a>
  </figure>
  <figure v-else class="diagram journey" aria-label="Explore the steps">
    <div class="track" :class="{ checks: name === 'checks' }">
      <button v-for="([icon, title], index) in steps" :key="title" type="button"
        :aria-pressed="current === index" @click="current = index">
        <span class="station"><GuideIcon :name="icon" /></span>
        <span>{{ title }}</span>
      </button>
    </div>
    <div v-if="name === 'checks'" class="retry">
      <span>Failed? Fix and retest</span>
    </div>
    <figcaption aria-live="polite" aria-atomic="true">
      <span class="number">{{ current + 1 }} / {{ steps.length }}</span>
      <span>{{ steps[current][2] }}</span>
    </figcaption>
  </figure>
</template>

<style scoped>
.choices { padding-inline: clamp(14px, 4%, 26px); }
.choices a {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 7% minmax(0, 1fr) 14px;
  align-items: center;
  gap: 4%;
  min-height: 76px;
  padding-block: 10px;
  font-size: 15px;
  line-height: 1.35;
  text-decoration: none;
  color: var(--vp-c-text-1);
}
.choices a + a { border-top: 1px solid var(--vp-c-divider); }
.choices a:hover .method { text-decoration: underline; }
.choices svg { width: 100%; color: var(--vp-c-text-3); }
.method { font-weight: 650; color: var(--vp-c-brand-1); }
.method small { display: block; margin-top: 3px; font-weight: 425; color: var(--vp-c-text-2); font-size: 13px; }
.track { display: flex; align-items: stretch; padding: 22px 1% 18px; }
.track button {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 9px;
  padding: 4px 0;
  font-size: 14px;
  font-weight: 555;
  line-height: 1.25;
  border-radius: 8px;
}
.track button::before, .track button::after {
  content: ''; pointer-events: none; position: absolute; top: 28px; left: calc(50% + 34px);
  width: calc(100% - 68px); height: 1.5px; background: var(--vp-c-text-3);
}
.track button::after {
  left: calc(150% - 42px); width: 8px; height: 8px; background: none;
  border-top: 1.5px solid; border-right: 1.5px solid; color: var(--vp-c-text-3);
  transform: translateY(-3.4px) rotate(45deg);
}
.track button:last-child::before, .track button:last-child::after { display: none; }
.station {
  display: grid; place-items: center; width: 48px; height: 48px;
  background: var(--vp-c-bg); box-shadow: inset 0 0 0 1px var(--vp-c-border);
  border-radius: 50%; color: var(--vp-c-brand-1);
}
button:hover .station { box-shadow: inset 0 0 0 2px currentColor; }
button[aria-pressed=true] { color: var(--vp-c-brand-1); font-weight: 700; }
button[aria-pressed=true] .station {
  color: var(--vp-button-brand-text); background: var(--vp-c-brand-1); box-shadow: none;
}
.track.checks { padding-bottom: 8px; }
.retry {
  position: relative;
  margin: 0 auto 30px;
  width: 25%;
  height: 27px;
  border: 1.5px dashed var(--vp-c-text-3);
  border-top: 0;
  border-radius: 0 0 10px 10px;
  text-align: center;
}
.retry span {
  position: absolute;
  top: 16px; left: 50%; transform: translateX(-50%);
  font-size: 13px; font-weight: 520; color: var(--vp-c-text-2); white-space: nowrap;
  background: var(--vp-c-bg-alt); padding-inline: 7px;
}
.retry::before {
  content: ''; position: absolute; left: -5px; top: 0; width: 8px; height: 8px;
  border-left: 1.5px solid var(--vp-c-text-3); border-top: 1.5px solid var(--vp-c-text-3);
  transform: rotate(45deg);
}
.journey figcaption { display: flex; align-items: baseline; gap: 14px; min-height: 74px; }
.number { white-space: nowrap; color: var(--vp-c-brand-1); font-variant-numeric: tabular-nums; font-weight: 650; }
@container (max-width: 465px) {
  .track { padding-inline: 3px; gap: 0; }
  .station { height: 34px; width: 34px; }
  .station svg { width: 19px; }
  .track button { font-size: 12px; min-width: 0; overflow-wrap: normal; padding-inline: 1px; }
  .track button::before { top: 21px; left: calc(50% + 19px); width: calc(100% - 38px); }
  .track button::after { top: 22px; left: calc(150% - 26px); width: 6px; height: 6px; }
  .journey figcaption { gap: 9px; min-height: 114px; }
  .choices a { font-size: 14px; }
}
</style>
