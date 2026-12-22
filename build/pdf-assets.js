import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
export function pdfAssetsPlugin() {
  const require = createRequire(import.meta.url)
  const root = dirname(require.resolve('pdfjs-dist/package.json'))
  const files = new Map()
  const collect = (directory) => {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const relative = posix.join(directory, entry.name)
      if (entry.isDirectory()) collect(relative)
      else if (entry.isFile()) files.set(`pdfjs/${relative}`, join(root, relative))
    }
  }
  for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) collect(directory)
  return {
    name: 'nexora-pdf-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url || '/', 'http://localhost').pathname
        const file = files.get(pathname.replace(/^\//, ''))
        if (!file) return next()
        response.setHeader(
          'Content-Type',
          file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
        )
        response.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const [fileName, path] of files) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) })
      }
    }
  }
}
