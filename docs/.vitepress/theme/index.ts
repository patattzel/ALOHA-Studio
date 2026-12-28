import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import Film from './Film.vue'
import './studio.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) { app.component('Film', Film) },
  Layout: () => h(DefaultTheme.Layout, null, {
    'home-hero-image': () => h(Film, { id:'tour', title:'A volunteer planner in 24 seconds' })
  })
}
