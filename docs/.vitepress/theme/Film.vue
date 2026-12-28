<script setup>
import { withBase } from 'vitepress'
defineProps({ id: String, title: String })
</script>
<template>
  <figure class="film">
    <video :aria-label="title" :poster="withBase('/'+id+'.webp')" :src="withBase('/'+id+'.mp4')" controls playsinline preload="none"></video>
    <figcaption>{{ title }} · <a :href="withBase('/'+id+'.mp4')">Open MP4</a></figcaption>
  </figure>
</template>
<style scoped>
.film{width:100%;margin:1.6rem 0}
video{width:100%;aspect-ratio:16/9;border-radius:14px;background:#092f30;box-shadow:0 10px 30px #00282521;display:block}
figcaption{margin:10px 0;font-size:14px;color:var(--vp-c-text-2);text-align:center}
a{color:var(--vp-c-brand-1);text-decoration:underline;text-underline-offset:3px}
</style>
