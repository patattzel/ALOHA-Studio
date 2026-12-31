import { defineConfig } from 'vitepress'

const base = '/ALOHA-Studio/'
const repository = 'https://github.com/patattzel/ALOHA-Studio'

export default defineConfig({
  title: 'ALOHA Studio',
  description: 'Build, test and publish a web app on your own server.',
  lang: 'en-US',
  base,
  head: [
    ['link', { rel: 'icon', type: 'image/png', sizes: '256x256', href: base + 'logo.png' }],
    ['meta', { name: 'theme-color', media: '(prefers-color-scheme: light)', content: '#ffffff' }],
    ['meta', { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#141311' }]
  ],
  srcExclude: ['ux-prototype.html', 'ux-study.md', 'stability-audit-0.7.md'],
  themeConfig: {
    logo: '/logo.png',
    search: {
      provider: 'local',
      options: {
        translations: { button: { buttonText: 'Search guides', buttonAriaLabel: 'Search guides' } }
      }
    },
    nav: [
      { text: 'Guide', link: '/getting-started', activeMatch: '^/(getting-started|migrate|atlas|architecture|aloha-review|research|design-system)' },
      { text: 'Install', link: '/install', activeMatch: '^/(install|docker|vps|operations)' },
      { text: 'Agents', link: '/isolated-agents', activeMatch: '^/(isolated-agents|offline|quality)' },
      { text: 'Videos', link: '/videos' },
      { text: 'GitHub', link: repository }
    ],
    sidebar: [
      { text: 'Get started', items: [
        { text: 'Your first app', link: '/getting-started' },
        { text: 'Migrate a website', link: '/migrate' },
        { text: 'Atlas demo', link: '/atlas' },
        { text: 'Video guides', link: '/videos' }
      ] },
      { text: 'Host Studio', items: [
        { text: 'Choose an installation', link: '/install' },
        { text: 'Docker Compose', link: '/docker' },
        { text: 'Ubuntu VPS or bare metal', link: '/vps' },
        { text: 'HTTPS, updates and backups', link: '/operations' }
      ] },
      { text: 'Build and test', items: [
        { text: 'Isolated agents', link: '/isolated-agents' },
        { text: 'Offline Linux', link: '/offline' },
        { text: 'Checks and project memory', link: '/quality' }
      ] },
      { text: 'Under the hood', items: [
        { text: 'Architecture', link: '/architecture' },
        { text: 'The ALOHA experiment', link: '/aloha-review' },
        { text: 'Research and Insights', link: '/research' },
        { text: 'Design and sharing', link: '/design-system' }
      ] }
    ],
    footer: {
      message: 'ALOHA Studio is an independent open source project under the <a href="' + repository + '/blob/main/LICENSE">MIT license</a>.'
    }
  }
})
