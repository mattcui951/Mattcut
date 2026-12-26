import {fileURLToPath} from 'node:url'
import {defineConfig, type Plugin} from 'vite'
import react from '@vitejs/plugin-react'
import {notices} from './scripts/notices.mjs'

type Chunk={type:string, moduleIds?:string[], imports?:string[], viteMetadata?:{importedCss:Set<string>}}
/** The editor's own file, those it imports statically, and the style sheets of all of them. */
export function editorFiles(bundle:Record<string,Chunk>) {
  const main=Object.keys(bundle).find((file)=>bundle[file].moduleIds?.some((id)=>id.endsWith('/src/main.tsx')))
  if(!main) throw Error('The bundle has no file made from src/main.tsx.')
  const scripts=new Set<string>(), styles=new Set<string>()
  const add=(file:string)=>{
    if(scripts.has(file) || bundle[file]?.type!=='chunk') return
    scripts.add(file)
    bundle[file].imports?.forEach(add)
    // As Vite orders them: those of the imported files come first.
    bundle[file].viteMetadata?.importedCss.forEach((style)=>styles.add(style))
  }
  add(main)
  return {scripts:[...scripts], styles:[...styles]}
}
/** The page starts with src/start.ts, which loads the editor with import(). This names the editor's files in the page, so that they load at once. */
export function preloadEditor():Plugin {
  let base:string
  return {
    name:'preload-editor', apply:'build',
    configResolved(config){ base=config.base },
    transformIndexHtml:{order:'post', handler(html,{bundle}){
      const {scripts,styles}=editorFiles(bundle as unknown as Record<string,Chunk>)
      const links=(rel:string,files:string[])=>files.map((file)=>base+file).filter((href)=>!html.includes(`"${href}"`))
        .map((href)=>({tag:'link', attrs:{rel, crossorigin:true, href}, injectTo:'head' as const}))
      return [...links('modulepreload',scripts), ...links('stylesheet',styles)]
    }},
  }
}
const {page,worker}=notices(fileURLToPath(new URL('.',import.meta.url)))
export default defineConfig({base:'/mattcut/',plugins:[react(),preloadEditor(),page],worker:{plugins:()=>[worker]},server:{host:'127.0.0.1',port:5173,strictPort:true}})
