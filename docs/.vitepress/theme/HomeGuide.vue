<script setup lang="ts">
import ReleaseDemo from './ReleaseDemo.vue'
import { withBase } from 'vitepress'

const installations = [
  { name: 'Docker Compose', detail: 'Build from source on a Linux server with Docker.', path: '/docker.html' },
  { name: 'Ubuntu', detail: 'Run Studio as a system service on a VPS or dedicated machine.', path: '/vps.html' },
  { name: 'Cloudron', detail: 'Use the Community App catalog and your Cloudron login.', path: '/install.html#cloudron' }
]

const guides = [
  { name: 'Migrate an existing site', path: '/migrate.html' },
  { name: 'Give an agent a private copy', path: '/isolated-agents.html' },
  { name: 'Check a draft before publishing', path: '/quality.html' },
  { name: 'Back up a standalone installation', path: '/operations.html#back-up-and-restore' }
]
</script>

<template>
  <main class="guide-home">
    <header class="guide-intro guide-width">
      <div>
        <h1>Build a web app <em>on your server.</em></h1>
        <p>Describe your app in Chat. Test the draft on your phone and publish when you’re ready.</p>
        <div class="guide-actions">
          <a class="guide-install" :href="withBase('/install.html')">Install Studio</a>
          <a class="guide-text" :href="withBase('/getting-started.html')">Build your first app</a>
        </div>
      </div>
      <slot />
    </header>

    <section class="guide-section guide-width guide-change" aria-labelledby="change">
      <div>
        <h2 id="change">When do visitors see an edit?</h2>
        <p>Try the three steps in this Safe Preview example. Watch the heading on each page.</p>
        <a class="guide-text" :href="withBase('/architecture.html')">Explore the architecture</a>
      </div>
      <ReleaseDemo />
    </section>

    <section class="guide-section guide-width" aria-labelledby="hosting">
      <div>
        <h2 id="hosting">Where will you run Studio?</h2>
        <p>Each installation hosts one app. Choose the guide for your server.</p>
        <a class="guide-text" :href="withBase('/install.html')">Compare options</a>
      </div>
      <ul class="guide-list">
        <li v-for="item in installations" :key="item.path">
          <a :href="withBase(item.path)">
            <span>{{ item.name }}</span>
            <span class="guide-detail">{{ item.detail }}</span>
          </a>
        </li>
      </ul>
    </section>

    <section class="guide-demo" aria-labelledby="atlas">
      <div class="guide-width">
        <div>
          <p class="guide-label">Atlas demo</p>
          <h2 id="atlas">Send a crew to the main stage.</h2>
          <p>Open a request on the festival map, assign a team and follow the job until it’s done. This starter uses fictional data and works without an AI account.</p>
          <a class="guide-text" :href="withBase('/atlas.html')">Try the Atlas demo</a>
        </div>
        <img :src="withBase('/atlas.png')" alt="The Atlas festival map with a riverside stage, food stalls and three open crew requests" loading="lazy" width="1450" height="1019" />
      </div>
    </section>

    <section class="guide-section guide-width" aria-labelledby="topics">
      <div>
        <h2 id="topics">Explore the guides</h2>
        <a class="guide-text" :href="withBase('/videos.html')">Watch the walkthroughs</a>
      </div>
      <ul class="guide-list">
        <li v-for="item in guides" :key="item.path">
          <a :href="withBase(item.path)">{{ item.name }}</a>
        </li>
      </ul>
    </section>
  </main>
</template>
