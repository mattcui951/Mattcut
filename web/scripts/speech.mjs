import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const root = 'public/speech',
  runtime = root + '/runtime'
await mkdir(runtime, { recursive: true })
const distribution = 'node_modules/@huggingface/transformers'
for (const name of [
  'transformers.min.js',
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
]) {
  await copyFile(distribution + '/dist/' + name, runtime + '/' + name)
}
await copyFile(distribution + '/LICENSE', root + '/apache.txt')
const shared = {
  'preprocessor_config.json': 'A6A76D28C93EDB273669EB9E0B0636A2BDDBB1272C3261E47B7CA6DFDBAC1B8D',
  'tokenizer_config.json': '2A4C4281CF9F51AC6CCC406FDC711A087AFE6530F671FA7B80953EDC498275CE',
  'tokenizer.json': '27FC476BFE7F17299480BE2273FC0608E4D5A99ABA2AB5DEC5374B4482D1A566',
}
const models = [
  {
    folder: 'tiny-v1',
    repo: 'Xenova/whisper-tiny',
    revision: '5332fcc35e32a33b86612b9a57a89be7906102b1',
    decoderParts: 2,
    hashes: {
      ...shared,
      'config.json': '2B2E4E519084E0EA028B19B153F95202735A971870D6844AA26E559EDD292E94',
      'generation_config.json': '68AC791FCB4999461A313472125042934656240BA1CBA7D1C2627FCBB19AC24C',
      'onnx/encoder_model_quantized.onnx': 'FD9D995B9DCB0520F0DBF6CF68651AF639FC385F594D9D876E69CA2802DC438E',
      'onnx/decoder_model_merged_quantized.onnx': '6C0C125986B007D2E3734BEC84C18BDA0152071B90B87FADAC6D7764499927A0',
    },
  },
  {
    folder: 'base-v1',
    repo: 'Xenova/whisper-base',
    revision: '64da57285918e20ea79ea5c88eed7197933abaa8',
    decoderParts: 4,
    hashes: {
      ...shared,
      'config.json': 'D1D347FDB422E6347C2F843A90D375AA67EA3F4B3E20D2C3075F9A9F6243685B',
      'generation_config.json': '3BBA359E33FDD6DC1C10F71846A477D339B0242F462F70EA1DD73274CAA38D05',
      'onnx/encoder_model_quantized.onnx': '3E345E977B55620A37C0C2B2AF0644E019AFDFAD562DCF71EB929BB7274285F9',
      'onnx/decoder_model_merged_quantized.onnx': 'A6BEB6BAABB66F00B6A686D828C95FFCA6146D51900CBAD0266CAD38F64CF861',
    },
  },
]
const partSize = 16 * 1024 * 1024
const read = async (file) =>
  readFile(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return Buffer.alloc(0)
  })
for (const { folder, repo, revision, decoderParts, hashes } of models) {
  const model = root + '/' + folder
  await mkdir(model + '/onnx', { recursive: true })
  for (const [file, hash] of Object.entries(hashes)) {
    const dest = model + '/' + file
    const paths = file === 'onnx/decoder_model_merged_quantized.onnx'
      ? Array.from({ length: decoderParts }, (_, i) => `${dest}.${i}`)
      : [dest]
    const valid = (bytes) => createHash('sha256').update(bytes).digest('hex').toUpperCase() === hash
    const existing = await Promise.all(paths.map(read))
    if (existing.slice(0, -1).every((part) => part.length === partSize) && valid(Buffer.concat(existing))) {
      continue
    }
    const res = await fetch(`https://huggingface.co/${repo}/resolve/${revision}/${file}`)
    if (!res.ok) throw Error(`Model download failed for ${folder}/${file}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (!valid(bytes)) throw Error(`Incorrect model hash for ${folder}/${file}`)
    for (const [i, path] of paths.entries()) {
      await writeFile(path, paths.length === 1 ? bytes : bytes.subarray(i * partSize, (i + 1) * partSize))
    }
  }
}
