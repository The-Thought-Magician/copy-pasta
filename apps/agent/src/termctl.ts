import { ACTIONS, type AgentMessage, type PhoneMessage } from '@copy-pasta/protocol'
import { type Attachment, TermError, type Terminals, type TermSink } from './terminals.ts'

export type TermMessage = Extract<
  PhoneMessage,
  {
    t:
      | 'term.open'
      | 'term.attach'
      | 'term.input'
      | 'term.resize'
      | 'term.detach'
      | 'term.kill'
      | 'term.read'
      | 'term.line'
      | 'term.typed'
  }
>

export type TermControl = {
  handle(message: TermMessage): Promise<void>
  detachAll(): void
}

type TermControlDeps = {
  terminals: Terminals
  allowed(): boolean
  // The device that sends these messages, and where to write what it does.
  owner: string
  audit(action: string, detail?: string): void
  post(message: AgentMessage): Promise<void>
}

export function createTermControl({
  terminals,
  allowed,
  owner,
  audit,
  post,
}: TermControlDeps): TermControl {
  const attached = new Map<string, Attachment>()

  const sink: TermSink = {
    output: (id, data) => post({ t: 'term.output', id, data }),
    closed(id, gone) {
      attached.delete(id)
      if (gone) post({ t: 'term.exit', id })
    },
  }

  async function withAttachment(id: string, use: (attachment: Attachment) => void): Promise<void> {
    const attachment = attached.get(id)
    if (attachment) use(attachment)
    else await post({ t: 'error', code: 'not_attached', message: 'terminal is not attached' })
  }

  function refuse(attachment: Attachment, re: string): Promise<void> {
    attachment.detach()
    return post({ t: 'error', code: 'locked', message: 'locked while opening', re })
  }

  async function run(message: TermMessage): Promise<void> {
    switch (message.t) {
      case 'term.open': {
        const { id, attachment } = await terminals.open(
          message.shell,
          message.cols,
          message.rows,
          sink,
          owner,
        )
        audit(ACTIONS.terminalOpened, message.shell)
        if (!allowed()) return refuse(attachment, message.re)
        attached.set(id, attachment)
        return post({ t: 'term.opened', re: message.re, id })
      }
      case 'term.attach': {
        attached.get(message.id)?.detach()
        const attachment = await terminals.attach(message.id, message.cols, message.rows, sink)
        if (!allowed()) return refuse(attachment, message.re)
        attached.set(message.id, attachment)
        return post({ t: 'ok', re: message.re })
      }
      case 'term.input':
        return withAttachment(message.id, (attachment) => attachment.write(message.data))
      case 'term.resize':
        return withAttachment(message.id, (attachment) =>
          attachment.resize(message.cols, message.rows),
        )
      case 'term.detach':
        attached.get(message.id)?.detach()
        attached.delete(message.id)
        return
      case 'term.typed':
        audit(ACTIONS.textTyped, `${message.length} characters`)
        return
      case 'term.kill':
        attached.get(message.id)?.detach()
        attached.delete(message.id)
        await terminals.kill(message.id)
        audit(ACTIONS.terminalClosed)
        return
      case 'term.read':
        return post({ t: 'term.text', re: message.re, text: await terminals.read(message.id) })
      case 'term.line':
        return post({
          t: 'term.text',
          re: message.re,
          text: await terminals.line(message.id, message.row),
        })
    }
  }

  return {
    async handle(message) {
      try {
        await run(message)
      } catch (error) {
        if (!(error instanceof TermError)) throw error
        await post({
          t: 'error',
          code: error.code,
          message: error.message,
          ...('re' in message ? { re: message.re } : {}),
        })
      }
    },
    detachAll() {
      for (const attachment of attached.values()) attachment.detach()
      attached.clear()
    },
  }
}
