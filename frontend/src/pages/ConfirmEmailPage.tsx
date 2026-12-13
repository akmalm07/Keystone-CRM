import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { BACKEND_URL } from '../consts'
import { useAuth } from '../hooks/useAuth'
import { Button } from '../components/ui/Button'

export function ConfirmEmailPage() {
  const [search] = useSearchParams()
  const [message, setMessage] = useState('')
  const [verified, setVerified] = useState(false)
  const [loading, setLoading] = useState(false)
  const { refreshUser } = useAuth()
  const token = search.get('token')

  async function confirm() {
    setLoading(true)
    try {
      const response = await fetch(BACKEND_URL + 'api/auth/email/confirm', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      setVerified(true)
      setMessage('Your email is verified.')
      await refreshUser()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not verify your email.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="mx-auto mt-16 max-w-md space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Verify your email</h1>
      <p role="status">{message || (token ? 'Confirm this email address for Keystone.' : 'This link is missing a verification token.')}</p>
      {token && !verified && <Button loading={loading} onClick={confirm}>Verify email</Button>}
      <Link className="block underline" to="/settings">Continue to Keystone</Link>
    </main>
  )
}
