import {
  Books,
  FileMd,
  FilePdf,
  FileDoc,
  FileCode,
  FileText,
  FileXls,
  Image,
  FilmStrip,
  MusicNotes
} from '@phosphor-icons/react'
const icons = {
  library: Books,
  code: FileCode,
  large: FileText,
  sheet: FileXls,
  pdf: FilePdf,
  doc: FileDoc,
  docx: FileDoc,
  image: Image,
  video: FilmStrip,
  audio: MusicNotes
}
export default function DocumentIcon({ kind }) {
  const Icon = icons[kind] || FileMd
  return <Icon weight="duotone" />
}
