import { randomId } from '@copy-pasta/protocol'
import { useEffect, useId, useState } from 'react'
import { MAX_COMMAND_CHARS, MAX_COMMANDS, type SavedCommand } from '../storage.ts'

type Props = {
  commands: SavedCommand[]
  // The stored list changes before the panel shows the change; a failed save is reported by the owner of the list.
  onChange(commands: SavedCommand[]): void
  onUse(command: SavedCommand): void
  onClose(): void
  problem: string | undefined
}

type Editing = { id: string | undefined; text: string; enter: boolean }

export function SavedCommands({ commands, onChange, onUse, onClose, problem }: Props) {
  const [editing, setEditing] = useState<Editing | undefined>()
  const [invalid, setInvalid] = useState<string | undefined>()
  const titleId = useId()
  const textId = useId()
  const index = commands.findIndex((command) => command.id === editing?.id)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  function save(draft: Editing) {
    if (draft.text.length > MAX_COMMAND_CHARS) {
      setInvalid(`Too long. The limit is ${MAX_COMMAND_CHARS} characters.`)
      return
    }
    const command = { id: draft.id ?? randomId(), text: draft.text, enter: draft.enter }
    onChange(
      draft.id
        ? commands.map((existing) => (existing.id === draft.id ? command : existing))
        : [...commands, command],
    )
    setEditing(undefined)
  }

  function move(by: -1 | 1) {
    const next = [...commands]
    const [moved] = next.splice(index, 1)
    next.splice(index + by, 0, moved as SavedCommand)
    onChange(next)
  }

  function edit(next: Editing | undefined) {
    setInvalid(undefined)
    setEditing(next)
  }

  return (
    <div className="overlay">
      <button
        type="button"
        className="backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        className="dialog saved-commands"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <h2 id={titleId}>{editing ? (editing.id ? 'Edit command' : 'New command') : 'Commands'}</h2>
        {problem && <p role="alert">{problem}</p>}
        {editing ? (
          <>
            <div className="field">
              <label htmlFor={textId}>Command</label>
              <textarea
                id={textId}
                rows={3}
                maxLength={MAX_COMMAND_CHARS}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={editing.text}
                onChange={(event) => setEditing({ ...editing, text: event.target.value })}
              />
            </div>
            <label className="saved-commands-enter">
              <input
                type="checkbox"
                checked={editing.enter}
                onChange={(event) => setEditing({ ...editing, enter: event.target.checked })}
              />
              Press Enter after typing it
            </label>
            {invalid && <p role="alert">{invalid}</p>}
            <div className="saved-commands-actions">
              <button
                type="button"
                className="btn primary"
                disabled={editing.text.trim() === ''}
                onClick={() => save(editing)}
              >
                Save
              </button>
              <button type="button" className="btn" onClick={() => edit(undefined)}>
                Cancel
              </button>
            </div>
            {editing.id && (
              <div className="saved-commands-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={index <= 0}
                  onClick={() => move(-1)}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={index === commands.length - 1}
                  onClick={() => move(1)}
                >
                  Move down
                </button>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    onChange(commands.filter((command) => command.id !== editing.id))
                    edit(undefined)
                  }}
                >
                  Delete
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            {commands.length === 0 ? (
              <p>No saved commands yet.</p>
            ) : (
              <ul className="saved-commands-list">
                {commands.map((command) => (
                  <li key={command.id} className="saved-commands-item">
                    <button
                      type="button"
                      className="btn saved-commands-use"
                      aria-label={`Type ${command.text}`}
                      onClick={() => onUse(command)}
                    >
                      <span className="saved-commands-text">{command.text}</span>
                      {command.enter && <span aria-hidden="true">↵</span>}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Edit ${command.text}`}
                      onClick={() => edit({ ...command })}
                    >
                      Edit
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {commands.length >= MAX_COMMANDS && (
              <p className="saved-commands-note">The limit is {MAX_COMMANDS} commands.</p>
            )}
            <div className="saved-commands-actions">
              <button
                type="button"
                className="btn primary"
                disabled={commands.length >= MAX_COMMANDS}
                onClick={() => edit({ id: undefined, text: '', enter: false })}
              >
                Add a command
              </button>
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
