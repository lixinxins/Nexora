export const documentFormats = {
  ...Object.fromEntries(
    'sql json xml yml yaml ini conf properties toml log csv tsv html js ts java py sh rs css'
      .split(' ')
      .map((ext) => [ext, { kind: 'code', mime: 'text/plain' }])
  ),
  md: { kind: 'markdown', mime: 'text/plain' },
  markdown: { kind: 'markdown', mime: 'text/plain' },
  mdown: { kind: 'markdown', mime: 'text/plain' },
  txt: { kind: 'markdown', mime: 'text/plain' },
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  gif: { kind: 'image', mime: 'image/gif' },
  webp: { kind: 'image', mime: 'image/webp' },
  bmp: { kind: 'image', mime: 'image/bmp' },
  svg: { kind: 'image', mime: 'image/svg+xml' },
  avif: { kind: 'image', mime: 'image/avif' },
  mp4: { kind: 'video', mime: 'video/mp4' },
  m4v: { kind: 'video', mime: 'video/mp4' },
  webm: { kind: 'video', mime: 'video/webm' },
  mov: { kind: 'video', mime: 'video/quicktime' },
  ogv: { kind: 'video', mime: 'video/ogg' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  aac: { kind: 'audio', mime: 'audio/aac' },
  flac: { kind: 'audio', mime: 'audio/flac' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
  docx: { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  doc: { kind: 'doc', mime: 'application/msword' }
}
export const documentKindLabels = {
  code: '代码',
  sheet: '电子表格',
  large: '大文本',
  library: '文档库',
  markdown: '文档',
  image: '图片',
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  docx: 'Word',
  doc: 'Word'
}
export const documentAccept = Object.keys(documentFormats)
  .map((extension) => '.' + extension)
  .join(',')
export function documentFormat(name) {
  return documentFormats[name.split('.').pop()?.toLowerCase() || '']
}
