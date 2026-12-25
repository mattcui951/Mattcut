// Adapted code, fonts and models we ship. The packages of the build are found by notices.mjs.
const xenova = (repo, revision) => `https://huggingface.co/Xenova/${repo}/tree/${revision}`
const decoderDivided = 'The decoder is divided into parts, weights unchanged.'
const bothDivided = 'The encoder and the decoder are divided into parts, weights unchanged.'
const helsinki =
  'Jörg Tiedemann and Santhosh Thottingal, Helsinki-NLP Research Group: OPUS-MT - Building open translation services for the World, 2020 (https://aclanthology.org/2020.eamt-1.61/)'

/** Projects whose code Transformers.js names as adapted in its source. It ships in transformers.min.js. */
export const adapted = [
  {
    name: 'audiobuffer-to-wav',
    copyright: 'Copyright (c) 2015 Jam3',
    license: 'MIT',
    source: 'https://github.com/Jam3/audiobuffer-to-wav',
    text: 'scripts/licences/audiobuffer-to-wav.txt',
  },
  {
    name: 'fft.js',
    copyright: 'Copyright Fedor Indutny, 2017.',
    license: 'MIT',
    source: 'https://github.com/indutny/fft.js',
    text: 'scripts/licences/fft.js.txt',
  },
  {
    name: 'huggingface_hub',
    copyright: 'Copyright 2022-present, the HuggingFace Inc. team.',
    license: 'Apache-2.0',
    source: 'https://github.com/huggingface/huggingface_hub',
    text: 'scripts/licences/huggingface_hub.txt',
  },
  {
    name: 'librosa',
    copyright: 'Copyright (c) 2013--2026, librosa development team.',
    license: 'ISC',
    source: 'https://github.com/librosa/librosa',
    text: 'scripts/licences/librosa.txt',
  },
  {
    name: 'llama-tokenizer-js',
    copyright: 'Copyright 2023 belladore.ai',
    license: 'MIT',
    source: 'https://github.com/belladoreai/llama-tokenizer-js',
    text: 'scripts/licences/llama-tokenizer-js.txt',
  },
  {
    name: 'torchaudio',
    copyright: 'Copyright (c) 2017 Facebook Inc. (Soumith Chintala), All rights reserved.',
    license: 'BSD-2-Clause',
    source: 'https://github.com/pytorch/audio',
    text: 'scripts/licences/torchaudio.txt',
  },
  {
    name: 'transformers',
    copyright: [
      'Copyright 2018- The Hugging Face team. All rights reserved.',
      'Copyright 2018 T5 Authors and HuggingFace Inc. team.',
    ],
    license: 'Apache-2.0',
    source: 'https://github.com/huggingface/transformers',
    text: 'scripts/licences/transformers.txt',
  },
]

const bySa = (version) => `CC BY-SA ${version} (https://creativecommons.org/licenses/by-sa/${version}/)`
/** Answers on Stack Overflow that Transformers.js names as adapted in its source, with the author and the licence. */
export const answers = [
  `https://stackoverflow.com/a/71091338/13989043 (no longer on the site, archived copy: https://web.archive.org/web/20221205172120/https://stackoverflow.com/questions/15251879/how-to-check-if-a-variable-is-a-typed-array-in-javascript/29651223), kungfooman, ${bySa('4.0')}`,
  `https://stackoverflow.com/a/6768642/13989043, ninjagecko, ${bySa('4.0')}`,
  `https://stackoverflow.com/a/43053803, rsp, ${bySa('4.0')}`,
  `https://stackoverflow.com/a/42919752/13989043, gyre, ${bySa('3.0')}`,
  `https://stackoverflow.com/a/55142565, anneb, ${bySa('4.0')}`,
]

/** With `package`, the version, licence, source and licence text come from the installed package. */
export const fonts = [
  {
    name: 'IBM Plex Mono',
    version: 'v6.3.0, font version 2.3',
    copyright: 'Copyright © 2017 IBM Corp. with Reserved Font Name "Plex"',
    license: 'OFL-1.1',
    text: 'src/fonts/IBMPlexMono-LICENSE.txt',
    source: 'https://github.com/IBM/plex/releases/tag/v6.3.0',
    original: 'https://github.com/IBM/plex',
    changes: 'None. The file is the one that IBM publishes.',
  },
  {
    name: 'Inter',
    package: '@fontsource-variable/inter',
    copyright: 'Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)',
    original: 'https://github.com/rsms/inter',
    changes: 'None. The reduced font files are the ones that Fontsource distributes.',
  },
]

/** A text file is given from the web folder. The licences in `sharedTexts` stand once at the end instead. */
export const models = [
  {
    name: 'CAM++ speaker embedding model',
    version: '784e3a3f975482734862a7fc6942c7fbbff63321',
    copyright: '3D-Speaker project, Alibaba DAMO Academy / Tongyi Lab',
    license: 'Apache-2.0',
    source: 'https://huggingface.co/Aivo/speaker-diarization-models/tree/784e3a3f975482734862a7fc6942c7fbbff63321',
    original: 'https://www.modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced',
    changes: 'The ONNX export by sherpa-onnx is divided into parts, weights unchanged.',
  },
  {
    name: 'OPUS-MT Chinese to English',
    version: '39d480d52a9ea3065a1f117adfe4dbc55de10e6f',
    copyright: helsinki,
    license: 'CC-BY-4.0',
    source: xenova('opus-mt-zh-en', '39d480d52a9ea3065a1f117adfe4dbc55de10e6f'),
    conversion: 'Xenova/opus-mt-zh-en, no licence stated for the conversion',
    original: 'https://huggingface.co/Helsinki-NLP/opus-mt-zh-en',
    changes: 'Converted to ONNX and quantized by Xenova. ' + bothDivided,
  },
  {
    name: 'OPUS-MT English to Chinese',
    version: '046f55aec303cdee3e0318604406d4df20f1e8ea',
    copyright: helsinki,
    license: 'Apache-2.0',
    source: xenova('opus-mt-en-zh', '046f55aec303cdee3e0318604406d4df20f1e8ea'),
    conversion: 'Xenova/opus-mt-en-zh, no licence stated for the conversion',
    original: 'https://huggingface.co/Helsinki-NLP/opus-mt-en-zh',
    changes: 'Converted to ONNX and quantized by Xenova. ' + bothDivided,
  },
  {
    name: 'Silero VAD',
    version: 'v5, e71cae966052b992a7eca6b17738916ce0eca4ec',
    copyright: 'Copyright (c) 2020-present Silero Team',
    license: 'MIT',
    text: 'public/speakers/LICENSE-Silero.txt',
    source: 'https://huggingface.co/onnx-community/silero-vad/tree/e71cae966052b992a7eca6b17738916ce0eca4ec',
    original: 'https://github.com/snakers4/silero-vad',
    changes: 'None.',
  },
  {
    name: 'Whisper Base',
    version: '64da57285918e20ea79ea5c88eed7197933abaa8',
    copyright: 'OpenAI, converted to ONNX and quantized by Xenova',
    license: 'Apache-2.0',
    source: xenova('whisper-base', '64da57285918e20ea79ea5c88eed7197933abaa8'),
    original: 'https://huggingface.co/openai/whisper-base',
    changes: decoderDivided,
  },
  {
    name: 'Whisper Tiny',
    version: '5332fcc35e32a33b86612b9a57a89be7906102b1',
    copyright: 'OpenAI, converted to ONNX and quantized by Xenova',
    license: 'Apache-2.0',
    source: xenova('whisper-tiny', '5332fcc35e32a33b86612b9a57a89be7906102b1'),
    original: 'https://huggingface.co/openai/whisper-tiny',
    changes: decoderDivided,
  },
]

export const sharedTexts = {
  'Apache-2.0': 'public/speakers/LICENSE-CAMPPlus.txt',
  'CC-BY-4.0': 'public/translation/cc-by-4.0.txt',
}
