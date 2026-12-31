import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import Film from './Film.vue'
import './studio.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('Film', Film)
  }
} satisfies Theme
