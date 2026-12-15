import type { Platform } from '../boot.ts'

const STEPS: Record<Platform, string> = {
  ios: 'Tap the Share button in Safari, then Add to Home Screen, then open copy-pasta from your home screen.',
  android:
    'Open the browser menu, tap Install app (or Add to Home screen), then open copy-pasta from your home screen.',
  other:
    'Use the browser menu to install this page as an app or add it to your home screen, then open it from there.',
}

export function InstallGate({ platform, onContinue }: { platform: Platform; onContinue(): void }) {
  return (
    <main className="panel">
      <h1>Add copy-pasta to your home screen</h1>
      <p>{STEPS[platform]}</p>
      <p>
        Pair from the installed app. On iPhone its storage is not shared with Safari, so a laptop
        paired in Safari would be forgotten.
      </p>
      <button type="button" className="btn" onClick={onContinue}>
        Continue in the browser
      </button>
    </main>
  )
}
