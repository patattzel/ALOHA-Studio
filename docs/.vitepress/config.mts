import { defineConfig } from 'vitepress'

const base = '/ALOHA-Studio/'
export default defineConfig({
  title: 'ALOHA Studio',
  description: 'Build, test and publish a web app on your own server.',
  lang: 'en-US',
  base,
  head: [['link', { rel:'icon', type:'image/png', sizes:'256x256', href:base+'logo.png' }]],
  srcExclude: ['ux-prototype.html', 'ux-study.md', 'stability-audit-0.7.md'],
  themeConfig: {
    logo:'/logo.png',
    search:{ provider:'local' },
    nav:[
      { text:'Guide', link:'/getting-started' },
      { text:'Install', link:'/install' },
      { text:'Agents', link:'/isolated-agents' },
      { text:'Videos', link:'/videos' }
    ],
    sidebar:[
      {text:'Get started',items:[
        {text:'Your first app',link:'/getting-started'},
        {text:'Migrate a website',link:'/migrate'},
        {text:'Atlas demo',link:'/atlas'},
        {text:'Video guides',link:'/videos'}
      ]},
      {text:'Host Studio',items:[
        {text:'Choose an installation',link:'/install'},
        {text:'Docker Compose',link:'/docker'},
        {text:'Ubuntu VPS or bare metal',link:'/vps'},
        {text:'HTTPS, updates and backups',link:'/operations'}
      ]},
      {text:'Build and test',items:[
        {text:'Isolated agents',link:'/isolated-agents'},
        {text:'Offline Linux',link:'/offline'},
        {text:'Checks and project memory',link:'/quality'}
      ]},
      {text:'Under the hood',items:[
        {text:'Architecture',link:'/architecture'},
        {text:'The ALOHA experiment',link:'/aloha-review'},
        {text:'Research and Insights',link:'/research'},
        {text:'Design and sharing',link:'/design-system'}
      ]}
    ],
    socialLinks:[{icon:'github',link:'https://github.com/patattzel/ALOHA-Studio'}],
    footer:{message:'ALOHA Studio · An independent open source project under the MIT license'}
  }
})
