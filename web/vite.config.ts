import {fileURLToPath} from 'node:url'
import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import {notices} from './scripts/notices.mjs'
const {page,worker}=notices(fileURLToPath(new URL('.',import.meta.url)))
export default defineConfig({base:'/mattcut/',plugins:[react(),page],worker:{plugins:()=>[worker]},server:{host:'127.0.0.1',port:5173,strictPort:true}})
