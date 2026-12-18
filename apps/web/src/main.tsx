import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { keepFocusVisible } from './focusScroll.ts'
import { registerServiceWorker } from './sw/register.ts'
import { App } from './ui/App.tsx'
import { buildAppProps } from './wiring.ts'

const root = document.getElementById('root')
if (!root) throw new Error('missing #root')

buildAppProps({ window, indexedDB, WebSocket }).then((props) => {
  createRoot(root).render(<App {...props} />)
})
keepFocusVisible(document)
void registerServiceWorker(navigator, document)
