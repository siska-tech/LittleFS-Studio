import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const mime = new Map([
  ['html', 'text/html; charset=utf-8'],
  ['mjs', 'text/javascript; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'],
  ['wasm', 'application/wasm'],
])

export function studioServer() {
  return createServer(async (request, response) => {
    const name = request.url === '/' ? 'index.html' : request.url.slice(1)
    const type = mime.get(name.split('.').at(-1))
    if (!/^[a-zA-Z0-9_-]+\.[a-z]+$/.test(name) || !type || request.method !== 'GET') {
      response.writeHead(404).end()
      return
    }
    try {
      const bytes = await readFile(new URL('../web/' + name, import.meta.url))
      response.writeHead(200, {
        'Content-Type': type,
        'Permissions-Policy': 'usb=(self), serial=(self)',
        'X-Content-Type-Options': 'nosniff',
      }).end(bytes)
    } catch {
      response.writeHead(404).end()
    }
  })
}
