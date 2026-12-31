// Package the same dashboard with a file-local transport and fabricated purchases.
// Build in memory. No Fly settings, live DB or Box credentials are used.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'vite'
import { createAgent } from '../src/agent.ts'

const agent = createAgent({ database: ':memory:' })
async function snapshot() {
  const data = agent.view('demo')
  const drafts: Record<string, string> = {}
  for (const c of data.cards) {
    if (c.status === 'open' || c.status === 'today')
      drafts[c.id] = await agent.prepare('demo', data.runId, c.id)
  }
  return { data, drafts }
}
const initial = await snapshot()
await agent.refresh('demo', true)
const delivered = await snapshot()
agent.close()

const art = Object.fromEntries(
  ['mark', 'gifts', 'camera', 'headphones', 'scarf', 'grain'].map((name) => [
    name,
    'data:image/svg+xml;base64,' + readFileSync('public/' + name + '.svg').toString('base64'),
  ]),
)
const entry = resolve('scripts/virtual-replay.tsx')
const dashboard = resolve('src/ui/Dashboard.tsx')
const css = resolve('src/ui/dashboard.css')
const compiled = await build({
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  resolve: { alias: { '@': resolve('src') } },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { write: false, lib: { entry, name: 'SecondThoughts', formats: ['iife'] } },
  plugins: [
    {
      name: 'offline-replay',
      enforce: 'pre',
      resolveId(id) {
        if (id === entry) return id
      },
      load(id) {
        if (id === resolve('src/ui/Purchases.tsx'))
          return 'export default function Purchases(){ return null }'
        if (id === entry)
          return `
        import {createRoot} from 'react-dom/client'
        import {MotionConfig} from 'motion/react'
        import Dashboard from '@/ui/Dashboard'
        createRoot(document.querySelector('#app')).render(<MotionConfig reducedMotion="user"><Dashboard/></MotionConfig>)
      `
        if (id === css) return readFileSync(css, 'utf8').replace('/grain.svg', art.grain)
        if (id !== dashboard) return
        const source = readFileSync(dashboard, 'utf8')
          .replaceAll(/src="\/(\w+)\.svg"/g, 'src={art.$1}')
          .replace(/src=\{\s*['"]\/['"]\s*\+\s*image\s*\+\s*['"]\.svg['"]\s*\}/, 'src={art[image]}')
          .replace("if (location.protocol !== 'file:')", 'if (false)')
          .replace('Box requires a connected server', 'Box is disabled in this offline replay')
          .replace(' documents checked', ' demo files · Offline')
        if (source.includes('.svg')) throw Error('Replay must inline every image')
        // Shadow fetch only within this virtual module. Keep global fetch untouched.
        return `
        const art=${JSON.stringify(art)}
        const initial=${JSON.stringify(initial)}, delivered=${JSON.stringify(delivered)}
        let active=initial
        async function fetch(path,init){
          const body=JSON.parse(init.body||'{}')
          if(path==='/api/returns?mode=demo')return Response.json(active.data)
          if(body.mode==='demo'){
            if(path==='/api/scans'){
              const next=body.proof?delivered:initial
              const changes=active===next?[]:next.data.changes
              active=next
              return Response.json({...active.data,changes})
            }
            const id=path.split('/')[3]
            if(body.runId===active.data.runId && Object.hasOwn(active.drafts,id) && path==='/api/returns/'+id+'/draft')
              return Response.json({draft:active.drafts[id]})
          }
          return Response.json({error:'This action is unavailable offline.'},{status:400})
        }
        ${source}
      `
      },
    },
  ],
})
const files = (Array.isArray(compiled) ? compiled : [compiled]).flatMap((result) => {
  if (!('output' in result)) throw Error('Expected an in-memory Vite build')
  return result.output
})
const js = files.find((file) => file.type === 'chunk')
const style = files.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
if (files.length !== 2 || js?.type !== 'chunk' || style?.type !== 'asset')
  throw Error('Unexpected replay assets')
const script = js.code.replace(/<\/script/gi, '<\\/script')
const hash = createHash('sha256').update(script).digest('base64')
const license = readFileSync('docs/Animate-UI-LICENSE', 'utf8')
const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Second Thoughts · Offline replay</title>
<link rel="icon" type="image/svg+xml" href="${art.mark}">
<!-- Animate UI
${license}
-->
<style>${style.source}</style>
</head><body><div id="app"><noscript>Enable JavaScript to view this offline replay.</noscript></div><script>${script}</script></body></html>`
mkdirSync('review', { recursive: true })
writeFileSync('review/Second-Thoughts.html', html)
console.log('Created review/Second-Thoughts.html (' + Buffer.byteLength(html) + ' bytes).')
