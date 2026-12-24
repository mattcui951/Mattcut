import assert from 'node:assert/strict'
import test from 'node:test'
import { shortRenderer } from '../src/renderer'

test('the name of the graphics card is all that is left of a renderer name', () => {
  for (const [raw, name] of [
    ['ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x00002803) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'NVIDIA GeForce RTX 4060 Ti'],
    ['ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11-27.20.100.8681)', 'Intel UHD Graphics 620'],
    ['ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'Intel Iris Xe Graphics'],
    ['ANGLE (AMD, AMD Radeon RX 6600 (RADV NAVI23), OpenGL 4.6)', 'AMD Radeon RX 6600'],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)', 'Apple M1 Pro'],
    ['ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar', 'NVIDIA GeForce GTX 980'],
    ['Mesa Intel(R) UHD Graphics 620 (KBL GT2)', 'Intel UHD Graphics 620'],
    ['NVIDIA GeForce RTX 3080/PCIe/SSE2', 'NVIDIA GeForce RTX 3080'],
    ['Apple GPU', 'Apple GPU'],
  ]) assert.deepEqual(shortRenderer(raw), { name, software: false }, raw)
})
test('a software renderer is the processor, and a hidden name is nothing', () => {
  for (const raw of [
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'llvmpipe (LLVM 15.0.7, 256 bits)', 'Apple Software Renderer',
  ]) assert.deepEqual(shortRenderer(raw), { name: 'the processor', software: true }, raw)
  for (const raw of [undefined, null, '', 'WebKit WebGL', 'Mozilla']) assert.equal(shortRenderer(raw), undefined)
})
