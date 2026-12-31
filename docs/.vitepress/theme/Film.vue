<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import { films } from './films'

const props = defineProps<{ id: keyof typeof films, title: string, chapters?: boolean }>()
const guide = computed(() => films[props.id])
const src = computed(() => withBase('/' + props.id + '.mp4'))
const video = ref<HTMLVideoElement>()
const covered = ref(false)
const failed = ref(false)
const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')

// Without hydration the browser's own controls and the MP4 link still work.
onMounted(() => { covered.value = !!video.value?.paused })
async function start(at = 0) {
  const player = video.value
  if (!player) return
  covered.value = false
  failed.value = false
  if (player.currentTime !== at) player.currentTime = at
  const playback = player.play()
  await nextTick()
  player.focus({ preventScroll: true })
  if (props.chapters) player.scrollIntoView({ block: 'nearest' })
  try {
    await playback
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) failed.value = true
  }
}
</script>

<template>
  <figure class="film">
    <div class="screen">
      <video ref="video" :aria-label="title" :poster="withBase('/' + id + '.webp')"
        :src="src" :controls="!covered" playsinline preload="none"
        @ended="covered = true" @play="covered = false" @error="failed = true" />
      <button v-if="covered" type="button" class="play" :aria-label="'Play ' + title" @click="start()">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M6 4.7c0-1.4 1.5-2.2 2.7-1.5l12 7.3c1.1.7 1.1 2.3 0 3l-12 7.3C7.5 21.5 6 20.7 6 19.3z" />
        </svg>
      </button>
    </div>
    <figcaption>
      <span>{{ title }} <span class="duration">{{ clock(guide.duration) }}</span></span>
      <a :href="src" :aria-label="'Open MP4 — ' + title">Open MP4</a>
    </figcaption>
    <p v-if="failed" role="alert">Playback failed. Use Open MP4 to try a separate player.</p>
    <details v-if="chapters">
      <summary>Steps and timestamps</summary>
      <ol>
        <li v-for="[time, name, text] in guide.steps" :key="time">
          <button type="button" :aria-label="'Play ' + name + ' at ' + clock(time)" @click="start(time)">
            {{ clock(time) }}
          </button>
          <span><strong>{{ name }}</strong>{{ text }}</span>
        </li>
      </ol>
    </details>
  </figure>
</template>

<style scoped>
.film { margin: 1.75rem 0; min-width: 0; }
.screen { position: relative; border-radius: 16px; overflow: hidden; background: var(--vp-c-bg-alt); box-shadow: var(--guide-shadow); }
.screen:focus-within { outline: 3px solid var(--vp-c-brand-1); outline-offset: 3px; }
video { display: block; width: 100%; aspect-ratio: 16/9; scroll-margin-block: 100px 18px; }
.play { position: absolute; inset: 0; display: grid; place-items: center; width: 100%; height: 100%; background: linear-gradient(135deg, transparent 60%, #1523260a); box-shadow: inset 0 0 0 1px #1c19171f; border-radius: inherit; }
.play svg { width: clamp(54px, 5vw, 74px); height: auto; padding: 17px; color: white; background: #0a5852f5; border: 2px solid #ffffffc9; border-radius: 50%; box-shadow: 0 4px 18px #193a3640; }
.play:hover svg { background: #0d6e66; }
@media (prefers-reduced-motion: no-preference) {
  .play svg { transition: transform .2s; }
  .play:hover svg { transform: scale(1.07); }
}
figcaption { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-top: 14px; font-size: 14px; font-weight: 550; line-height: 1.5; }
figcaption a { color: var(--vp-c-brand-1); white-space: nowrap; font-size: 13px; }
figcaption a:hover { text-decoration: underline; }
.duration { margin-inline-start: .4em; font-weight: 450; color: var(--vp-c-text-2); font-variant-numeric: tabular-nums; }
details { margin-top: .7rem; border-block: 1px solid var(--vp-c-divider); font-size: 15px; }
summary { padding: 10px 0; color: var(--vp-c-brand-1); cursor: pointer; font-weight: 550; }
.film ol { list-style: none; margin: 0; padding: 0 0 1rem; }
.film li { display: flex; align-items: baseline; gap: 16px; line-height: 1.55; color: var(--vp-c-text-2); }
li strong { display: block; color: var(--vp-c-text-1); }
li button { padding: .45rem .65rem; border-radius: 7px; color: var(--vp-c-brand-1); background: var(--vp-c-brand-soft); font-variant-numeric: tabular-nums; }
li button:hover { text-decoration: underline; }
</style>
