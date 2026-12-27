const fs = require('node:fs')
const path = require('node:path')
const { Resvg } = require('@resvg/resvg-js')
const { preparePlugin } = require('./stdutils.cjs')

const desktop = path.resolve(__dirname, '..')
const web = path.join(desktop, '../web')
const required = [
  'index.html',
  'demo/1.mp4',
  'demo/credits.txt',
  'speech/recognize.js',
  'speech/notices.txt',
  'speech/runtime/transformers.min.js',
  'speech/runtime/ort-wasm-simd-threaded.jsep.mjs',
  'speech/runtime/ort-wasm-simd-threaded.jsep.wasm',
  'speakers/identify.js',
  'speakers/NOTICE.txt',
  'speakers/silero-v5.onnx',
  'speakers/campplus-v1.onnx.0',
  'speakers/campplus-v1.onnx.1',
  'translation/translate.js',
  'translation/credits.txt',
  'THIRD-PARTY-NOTICES.txt',
]
for (const [model, decoderParts] of [['tiny-v1', 2], ['base-v1', 4]]) {
  const directory = `speech/${model}`
  for (const file of ['config', 'generation_config', 'preprocessor_config', 'tokenizer', 'tokenizer_config']) {
    required.push(`${directory}/${file}.json`)
  }
  required.push(`${directory}/onnx/encoder_model_quantized.onnx`)
  for (let part = 0; part < decoderParts; part++) {
    required.push(`${directory}/onnx/decoder_model_merged_quantized.onnx.${part}`)
  }
}
for (const asset of required) {
  if (!fs.statSync(path.join(web, 'dist', asset), { throwIfNoEntry: false })?.size) {
    throw Error(`Missing web/dist/${asset}. Run npm ci and npm run build in web first.`)
  }
}

const source = fs.readFileSync(path.join(web, 'public/mark.svg'), 'utf8')
const artwork = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect x="16" y="16" width="480" height="480" rx="96" fill="#17191c"/>
  <svg x="83" y="102" width="346" height="308">${source}</svg>
</svg>`
const icon = new Resvg(artwork, { fitTo: { mode: 'width', value: 512 } })
const output = path.join(desktop, 'out')
fs.mkdirSync(output, { recursive: true })
fs.writeFileSync(path.join(output, 'icon.png'), icon.render().asPng())
if (process.platform === 'win32') preparePlugin(output)
