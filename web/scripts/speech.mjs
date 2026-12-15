import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const root = 'public/speech',
  model = root + '/tiny-v1',
  runtime = root + '/runtime'
await mkdir(runtime, { recursive: true })
await mkdir(model + '/onnx', { recursive: true })
const distribution = 'node_modules/@huggingface/transformers'
for (const name of [
  'transformers.min.js',
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
]) {
  await copyFile(distribution + '/dist/' + name, runtime + '/' + name)
}
await copyFile(distribution + '/LICENSE', root + '/apache.txt')
const revision = '5332fcc35e32a33b86612b9a57a89be7906102b1'
const hashes = {
  'config.json': '2B2E4E519084E0EA028B19B153F95202735A971870D6844AA26E559EDD292E94',
  'generation_config.json': '68AC791FCB4999461A313472125042934656240BA1CBA7D1C2627FCBB19AC24C',
  'preprocessor_config.json': 'A6A76D28C93EDB273669EB9E0B0636A2BDDBB1272C3261E47B7CA6DFDBAC1B8D',
  'tokenizer_config.json': '2A4C4281CF9F51AC6CCC406FDC711A087AFE6530F671FA7B80953EDC498275CE',
  'tokenizer.json': '27FC476BFE7F17299480BE2273FC0608E4D5A99ABA2AB5DEC5374B4482D1A566',
  'onnx/encoder_model_quantized.onnx': 'FD9D995B9DCB0520F0DBF6CF68651AF639FC385F594D9D876E69CA2802DC438E',
  'onnx/decoder_model_merged_quantized.onnx':
    '6C0C125986B007D2E3734BEC84C18BDA0152071B90B87FADAC6D7764499927A0',
}
const read = async (file) =>
  readFile(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return Buffer.alloc(0)
  })
for (const [file, hash] of Object.entries(hashes)) {
  const dest = model + '/' + file,
    split = file.includes('merged')
  let bytes = split ? Buffer.concat([await read(dest + '.0'), await read(dest + '.1')]) : await read(dest)
  const valid = () => createHash('sha256').update(bytes).digest('hex').toUpperCase() === hash
  if (valid()) continue
  if (!valid()) {
    const res = await fetch('https://huggingface.co/Xenova/whisper-tiny/resolve/' + revision + '/' + file)
    if (!res.ok) throw Error('Model download failed for ' + file)
    bytes = Buffer.from(await res.arrayBuffer())
  }
  if (!valid()) throw Error('Incorrect model hash for ' + file)
  if (split) {
    await writeFile(dest + '.0', bytes.subarray(0, 16 * 1024 * 1024))
    await writeFile(dest + '.1', bytes.subarray(16 * 1024 * 1024))
  } else await writeFile(dest, bytes)
}
