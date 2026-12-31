import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import Film from './Film.vue'
import GuideMap from './GuideMap.vue'
import './studio.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('Film', Film)
    app.component('GuideMap', GuideMap)
  }
} satisfies Theme
