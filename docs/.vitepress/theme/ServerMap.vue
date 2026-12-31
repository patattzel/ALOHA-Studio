<script setup lang="ts">
import { ref } from 'vue'
import GuideIcon from './GuideIcon.vue'
const standalone = ref(false)
</script>

<template>
  <figure class="diagram server-map" aria-label="How the app router selects a server">
    <div class="switch" role="group" aria-label="Installation">
      <button type="button" :aria-pressed="!standalone" @click="standalone = false">Cloudron</button>
      <button type="button" :aria-pressed="standalone" @click="standalone = true">Docker / Ubuntu</button>
    </div>
    <div class="network">
      <div class="node">
        <GuideIcon name="browser" />
        <strong>Studio</strong>
        <span>{{ standalone ? 'club.example.org' : 'studio.example.org' }}/<wbr>_studio/</span>
      </div>
      <div class="node">
        <GuideIcon name="live" />
        <strong>Visitor</strong>
        <span>club.example.org/</span>
      </div>
      <div class="branch in" aria-hidden="true"></div>
      <div class="branch in" aria-hidden="true"></div>
      <div class="router">
        <strong>App router</strong>
        <span>club.example.org</span>
      </div>
      <div class="branch out" aria-hidden="true"></div>
      <div class="branch out" aria-hidden="true"></div>
      <div class="node target">
        <span>Valid draft link</span>
        <strong>Preview</strong>
        <span>Working files</span>
      </div>
      <div class="node target">
        <span>Allowed visit</span>
        <strong>Live</strong>
        <span>Published files</span>
      </div>
    </div>
    <figcaption aria-live="polite">
      {{ standalone
        ? 'One hostname. Studio handles editor requests and forwards site requests to the app router.'
        : 'Two hostnames. Studio opens the preview on the site host with a short-lived draft link.' }}
      An expired link stops at the router.
    </figcaption>
  </figure>
</template>

<style scoped>
.switch { display: flex; width: fit-content; margin: 20px auto; padding: 3px; border: 1px solid var(--vp-c-border); border-radius: 12px; background: var(--vp-c-bg); }
.switch button { min-height: 38px; padding: 6px 14px; border-radius: 9px; font-size: 14px; font-weight: 560; }
.switch button[aria-pressed=true] { background: var(--vp-c-brand-1); color: var(--vp-button-brand-text); font-weight: 680; }
.switch button:hover { text-decoration: underline; }
.network { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 0 4% 24px; text-align: center; font-size: 14px; }
.node, .router {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin-inline: 5%;
  padding: 14px 5px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  border: 1px solid var(--vp-c-border);
  border-radius: 10px;
}
.node svg { color: var(--vp-c-brand-1); }
.network strong { font-size: 16px; }
.router {
  grid-column: 1 / -1;
  width: 46%;
  margin: auto;
  padding-block: 10px;
  background: var(--vp-c-brand-1);
  color: var(--vp-button-brand-text);
  border-color: transparent;
}
.router strong { color: inherit; }
.branch {
  position: relative;
  height: 46px;
  margin-left: 50%;
  color: var(--vp-c-brand-1);
  background: linear-gradient(currentColor,currentColor) center / 100% 2px no-repeat;
}
.branch::before, .branch::after { content: ''; position: absolute; top: 0; left: -1px; width: 2px; height: 50%; background: currentColor; }
.branch::after { top: 50%; left: auto; right: -1px; }
.branch + .branch { transform: scaleX(-1); margin-right: 50%; margin-left: 0; }
.branch.out { scale: 1 -1; }
.target { position: relative; }
.target::before, .router::before {
  content: ''; position: absolute; top: -10px; left: 50%; width: 9px; height: 9px;
  border-bottom: 2px solid var(--vp-c-brand-1); border-right: 2px solid var(--vp-c-brand-1);
  transform: translateX(-50%) rotate(45deg);
}
.router { position: relative; }
.target span:first-child { color: var(--vp-c-brand-1); font-weight: 570; }
@container (max-width: 480px) {
  .network { margin-inline: 1%; font-size: 12px; line-height: 1.4; }
  .network strong { font-size: 14px; }
  .node, .router { margin-inline: 3%; padding-inline: 2px; }
  .router { margin: auto; width: 55%; }
  .switch button { padding-inline: 10px; font-size: 13px; }
}
</style>
