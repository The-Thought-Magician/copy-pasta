import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { drawIcon, encodePng } from './png.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const output = join(root, '.vercel', 'output')
const func = join(output, 'functions', 'api', 'ws.func')
// Keep this close to the Redis region; bom1 is Mumbai.
const region = process.env.RELAY_REGION || 'bom1'
// The Hobby plan allows at most 300; Pro allows up to 800.
const maxDuration = Number(process.env.RELAY_MAX_DURATION || 800)

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
    ),
  )
  return files.flat().sort()
}

await rm(dist, { recursive: true, force: true })
await rm(output, { recursive: true, force: true })

// 1. The app.
await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' })

// 2. Icons drawn from the same shapes as public/icon.svg, no image libraries.
const icons = [
  ['icon-192.png', 192, 1],
  ['icon-512.png', 512, 1],
  ['icon-maskable-512.png', 512, 0.7],
  ['apple-touch-icon.png', 180, 1],
]
for (const [name, size, content] of icons) {
  await writeFile(join(dist, name), encodePng(size, drawIcon(size, content)))
}

// 3. The service worker, versioned by the content of what it caches.
const shellFiles = (await walk(dist))
  .map((file) => `/${relative(dist, file)}`)
  .filter((file) => !file.endsWith('.png') && file !== '/index.html')
const hash = createHash('sha256')
for (const file of shellFiles) hash.update(await readFile(join(dist, file)))
hash.update(await readFile(join(dist, 'index.html')))
const buildId = hash.digest('hex').slice(0, 12)
const shell = ['/', ...shellFiles]
await build({
  root,
  configFile: false,
  logLevel: 'warn',
  publicDir: false,
  define: { __BUILD_ID__: JSON.stringify(buildId), __SHELL__: JSON.stringify(shell) },
  build: {
    outDir: dist,
    emptyOutDir: false,
    target: 'es2022',
    lib: {
      entry: join(root, 'src/sw/entry.ts'),
      formats: ['iife'],
      name: 'sw',
      fileName: () => 'sw.js',
    },
  },
})

// 4. The relay and the ICE helper, each as one self-contained file: the protocol package is raw TypeScript, so
// everything but node's own modules (and ws's optional native helpers) is bundled in.
const iceFunc = join(output, 'functions', 'api', 'ice.func')
// The entry files live in entry/, not api/: Vercel builds every file under api/ as its own function, unbundled,
// and those replace the bundled ones written here.
for (const [entry, outDir, limit] of [
  ['entry/ws.ts', func, maxDuration],
  ['entry/ice.ts', iceFunc, 10],
]) {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    ssr: { noExternal: true },
    build: {
      ssr: join(root, entry),
      outDir,
      emptyOutDir: true,
      target: 'node24',
      minify: false,
      rollupOptions: {
        external: ['bufferutil', 'utf-8-validate'],
        output: { format: 'es', entryFileNames: 'index.mjs', codeSplitting: false },
      },
    },
  })
  await writeFile(
    join(outDir, '.vc-config.json'),
    `${JSON.stringify(
      {
        runtime: 'nodejs24.x',
        handler: 'index.mjs',
        launcherType: 'Nodejs',
        shouldAddHelpers: false,
        maxDuration: limit,
        regions: [region],
      },
      null,
      2,
    )}\n`,
  )
}

// 5. Build Output API layout: static files, the function, and the headers from vercel.json.
const config = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'))
const headerRoutes = config.headers.map((entry) => ({
  src: entry.source === '/(.*)' ? '/(.*)' : entry.source.replace('.', '\\.'),
  headers: Object.fromEntries(entry.headers.map((header) => [header.key, header.value])),
  continue: true,
}))
await cp(dist, join(output, 'static'), { recursive: true })
await mkdir(output, { recursive: true })
await writeFile(
  join(output, 'config.json'),
  `${JSON.stringify(
    {
      version: 3,
      routes: [
        ...headerRoutes,
        { handle: 'filesystem' },
        { src: '/api/ws', dest: '/api/ws' },
        { src: '/api/ice', dest: '/api/ice' },
      ],
    },
    null,
    2,
  )}\n`,
)

const size = async (file) => (await stat(file)).size
const assets = await walk(join(dist, 'assets'))
let total = 0
for (const file of assets) total += await size(file)
console.log(
  `app: ${assets.length} files in dist/assets, ${total} bytes, service worker ${await size(join(dist, 'sw.js'))} bytes`,
)
console.log(`relay: ${await size(join(func, 'index.mjs'))} bytes in one file`)
console.log(`ice: ${await size(join(iceFunc, 'index.mjs'))} bytes in one file`)
