import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { OpenLink } from './OpenLink.tsx'

function setup() {
  const conn = new FakeConnection()
  render(<OpenLink conn={conn} />)
  return { conn, user: userEvent.setup() }
}

const field = () => screen.getByLabelText('Link to open')
const button = () => screen.getByRole('button', { name: 'Open on laptop' })

describe('open a link on the laptop', () => {
  it('has a calm heading, an empty field and a disabled button', () => {
    setup()
    expect(screen.getByRole('heading', { name: 'Open on laptop' })).toBeInTheDocument()
    expect(field()).toHaveValue('')
    expect(button()).toBeDisabled()
  })

  it('sends the serialized link and says it was opened', async () => {
    const { conn, user } = setup()
    await user.type(field(), '  HTTPS://Example.com/a b?x=1&y=2  ')
    await user.click(button())
    expect(conn.last.message).toEqual({
      t: 'link.open',
      re: 'r1',
      url: 'https://example.com/a%20b?x=1&y=2',
    })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Opened on the laptop.')
    expect(field()).toHaveValue('')
  })

  it.each([
    'example.com',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.com/',
  ])('refuses %s without sending it', async (text) => {
    const { conn, user } = setup()
    await user.type(field(), text)
    await user.click(button())
    expect(await screen.findByRole('alert')).toHaveTextContent('Only web links')
    expect(conn.waiting).toHaveLength(0)
  })

  it('refuses a link over the limit with its own words', async () => {
    const { conn, user } = setup()
    await user.click(field())
    await user.paste(`https://example.com/${'a'.repeat(2048)}`)
    await user.click(button())
    expect(await screen.findByRole('alert')).toHaveTextContent('Too long. The limit is 2048')
    expect(conn.waiting).toHaveLength(0)
  })

  it('shows the error of the laptop and keeps the link', async () => {
    const { conn, user } = setup()
    await user.type(field(), 'https://example.com/')
    await user.click(button())
    await act(async () => conn.last.reject(new RequestError('failed', 'could not open the link')))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not open the link')
    expect(field()).toHaveValue('https://example.com/')
    expect(button()).toBeEnabled()
  })

  it('says when the laptop is not connected', async () => {
    const { conn, user } = setup()
    await user.type(field(), 'https://example.com/')
    await user.click(button())
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('not connected')
  })

  it('treats a reply that is not ok as a failure', async () => {
    const { conn, user } = setup()
    await user.type(field(), 'https://example.com/')
    await user.click(button())
    await act(async () => conn.last.resolve({ t: 'clip.text', re: 'r1', text: 'x' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  })

  it('disables the button while it waits', async () => {
    const { user } = setup()
    await user.type(field(), 'https://example.com/')
    await user.click(button())
    expect(screen.getByRole('button', { name: 'Opening' })).toBeDisabled()
  })
})
