import { studioServer } from './server.mjs'

studioServer().listen(8765, '127.0.0.1', () => {
  console.log('LittleFS Studio → http://127.0.0.1:8765/')
})
