import { loadConfig } from '../src/relay/config.ts'
import { createIceHandler, loadIceConfig } from '../src/relay/ice.ts'

export default createIceHandler({
  config: loadConfig(process.env),
  ice: loadIceConfig(process.env),
})
