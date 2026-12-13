import { useState, useEffect } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/Card'
import { Button } from '../components/ui/Button'
import type { ContactType, Preferences } from '../context/AuthContext'
import {
  Chrome,
  Mail,
  Bell,
  Shield,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import { useNavigate } from 'react-router-dom'
import { BACKEND_URL } from '../consts'

interface IntegrationCardProps {
  icon: React.ReactNode
  title: string
  description: string
  connected: boolean | null
  provider: 'google' | 'microsoft'
  available: boolean
}

function IntegrationCard({ icon, title, description, connected, provider, available }: IntegrationCardProps) {
  return (
    <div className="flex items-center gap-4 py-4 border-b border-[#f1f5f9] last:border-0">
      <div className="w-10 h-10 rounded-xl bg-[#f7f5ef] border border-[#d9e0df] flex items-center justify-center flex-shrink-0">
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <p className="text-sm font-medium text-ink">{title}</p>
          {connected === null ? null : connected ? (
            <span className="flex items-center gap-1 text-xs text-emerald-600">
              <CheckCircle2 className="w-3 h-3" />
              Connected
            </span>
          ) : (
            <span className="flex items-center gap-1 text-xs text-[#596e79]">
              <AlertCircle className="w-3 h-3" />
              Not connected
            </span>
          )}
        </div>
        <p className="text-xs text-[#596e79]">{description}</p>
      </div>
      {available ? <a className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-brand-dark"
        href={BACKEND_URL + 'auth/' + provider + '/connect'}>
        {connected ? 'Reconnect' : 'Connect'}
      </a> : <span className="text-xs text-slate-500">Unavailable</span>}
    </div>
  )
}

const options: ContactType[] = ['off', 'email', 'sms', 'both']

export function SettingsPage() {
  const { logout, user, refreshUser } = useAuth()
  const navigate = useNavigate()
  const [mailbox, setMailbox] = useState({ gmailConnected: null, outlookConnected: null, gmailAvailable: false, outlookAvailable: false })
  const mailboxResult = new URLSearchParams(window.location.search).get('mailbox')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [sentEmail, setSentEmail] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [notificationStatus, setNotificationStatus] = useState('')
  const [notificationBusy, setNotificationBusy] = useState(false)
  const [codeSent, setCodeSent] = useState(false)

  async function notificationAction(path: string, body: object, success: string) {
    setNotificationBusy(true)
    setNotificationStatus('')
    try {
      const response = await fetch(BACKEND_URL + path, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      if (path === 'api/settings/notification-phone') setCodeSent(true)
      if (path.endsWith('/confirm')) {
        setCodeSent(false)
        setCode('')
        await refreshUser()
      }
      setNotificationStatus(success)
    } catch (error) {
      setNotificationStatus(error instanceof Error ? error.message : 'Could not complete the request.')
    } finally {
      setNotificationBusy(false)
    }
  }

  const initials = user?.name.trim()
    .split(/\s+/)
    .map(word => word[0].toUpperCase())
    .join('')

  const [preferences, setPreferences] = useState<Preferences>({
    newLeadNotify: 'off',
    newMessageReplyNotify: 'off',
    weeklySummeryNotify: 'off',
  })

  useEffect(() => {
    if (!user) return

    setPreferences({
      newLeadNotify: user.newLeadNotify,
      newMessageReplyNotify: user.newMessageReplyNotify,
      weeklySummeryNotify: user.weeklySummeryNotify,
    })
  }, [user])

  useEffect(() => {
    const controller = new AbortController()
    void fetch(BACKEND_URL + 'api/onboarding', { credentials: 'include', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (data) setMailbox(data) })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  const handleChangePassword = async () => {
    setResetError(null)
    setSentEmail(false)
    try {
      const response = await fetch(BACKEND_URL + 'api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: user?.email }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      setSentEmail(true)
    } catch (error) {
      setResetError(error instanceof Error ? error.message : 'Could not request a reset email.')
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const response = await fetch(`${BACKEND_URL}api/settings/preferences`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify(preferences),
      })

      if (!response.ok) throw new Error('Unable to save preferences')
      setSaved(true)
      setTimeout(() => setSaved(false), 3000)
    } catch {
      alert('Unable to save preferences. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const handleLogout = async () => {
    await logout()
    navigate('/login')
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h2 className="text-lg font-semibold text-ink">Settings</h2>
        <p className="text-sm text-[#596e79] mt-0.5">Manage your account and integrations</p>
      </div>

      {/* Profile */}
      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4 pb-4 border-[#f1f5f9]">
            <div className="w-14 h-14 rounded-full bg-ink flex items-center justify-center">
              <span className="text-white text-lg font-semibold">{initials}</span>
            </div>
            <div>
              <p className="text-sm font-medium text-ink">{user?.name}</p>
              <p className="text-xs text-[#596e79]">{user?.email}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Integrations */}
      <Card>
        <CardHeader>
          <CardTitle>Integrations</CardTitle>
        </CardHeader>
        <CardContent className="py-0">
          {mailboxResult && mailboxResult !== 'connected' && (
            <p role="status" className="py-3 text-sm text-slate-700">
              {mailboxResult === 'pending' ? 'Gmail is connected. Inbox import will retry automatically.' :
                mailboxResult === 'conflict' ? 'This mailbox or provider is already linked.' : 'Mailbox connection was incomplete. You can try again.'}
            </p>
          )}
          <IntegrationCard
            icon={<Chrome className="w-5 h-5 text-[#475569]" />}
            title="Gmail"
            description="Import leads and send replies from Gmail"
            connected={mailbox.gmailConnected}
            available={mailbox.gmailAvailable}
            provider="google"
          />
          <IntegrationCard
            icon={<Mail className="w-5 h-5 text-[#475569]" />}
            title="Outlook"
            description="Import leads and send replies from Outlook"
            connected={mailbox.outlookConnected}
            available={mailbox.outlookAvailable}
            provider="microsoft"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Zillow and StreetEasy through Zapier</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm text-slate-700">
          <p>Ask your Keystone administrator for your webhook key and to assign incoming leads to your account.</p>
          <p>For Zillow, start with a <a className="font-medium underline" href="https://zapier.com/apps/zillow/integrations" target="_blank" rel="noreferrer">Zillow Tech Connect</a> trigger. For StreetEasy, send lead emails to <a className="font-medium underline" href="https://zapier.com/apps/email-parser/integrations/webhook" target="_blank" rel="noreferrer">Email Parser by Zapier</a>.</p>
          <p>In Webhooks by Zapier, add a JSON POST action to one of these URLs:</p>
          <ul className="space-y-1 break-all">
            <li><code>{window.location.origin}/webhook/zapier/zillow</code></li>
            <li><code>{window.location.origin}/webhook/zapier/streeteasy</code></li>
          </ul>
          <p>Set the <code>X-Keystone-Key</code> header and map <code>deliveryId</code> to a stable lead or email ID. Include <code>email</code> or an international-format <code>phone</code>. You can also send <code>name</code>, <code>address</code>, and <code>message</code>.</p>
        </CardContent>
      </Card>

      {/* Notifications */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#596e79]" />
            Notifications
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!user?.emailConfirmed && <Button disabled={notificationBusy}
            onClick={() => void notificationAction('api/auth/email/verification', {}, 'Check your inbox for a verification link.')}>
            Send verification email
          </Button>}
          {user?.notificationPhoneVerifiedAt && <p className="text-sm">Verified SMS number: {user.phone}</p>}
          {user?.emailConfirmed && (
            <div className="space-y-2">
              <label className="block text-sm" htmlFor="notification-phone">SMS notification number</label>
              <input className="rounded border px-2 py-1" id="notification-phone" type="tel" value={phone}
                onChange={event => setPhone(event.target.value)} placeholder="+1 212 555 0123" />
              <Button disabled={notificationBusy || !phone.trim()}
                onClick={() => void notificationAction('api/settings/notification-phone', { phone }, 'Check your phone for a code.')}>
                Send code
              </Button>
              {codeSent && <div>
                <label className="block text-sm" htmlFor="notification-code">Verification code</label>
                <input className="rounded border px-2 py-1" id="notification-code" inputMode="numeric" maxLength={6}
                  value={code} onChange={event => setCode(event.target.value)} />
                <Button disabled={notificationBusy || !/^\d{6}$/.test(code)}
                  onClick={() => void notificationAction('api/settings/notification-phone/confirm', { code }, 'SMS number verified.')}>
                  Verify number
                </Button>
              </div>}
            </div>
          )}
          {notificationStatus && <p className="text-sm" role="status">{notificationStatus}</p>}
          {[
            {
              key: 'newLeadNotify',
              label: 'New lead notifications',
              description: 'Receive a daily count of new leads',
            },
            {
              key: 'newMessageReplyNotify',
              label: 'Message replies',
              description: 'Receive a daily count of inbound replies',
            },
            {
              key: 'weeklySummeryNotify',
              label: 'Weekly summary',
              description: 'Receive a weekly performance summary',
            },
          ].map(({ key, label, description }) => {
            const value = preferences[key as keyof Preferences]

            return (
              <div
                key={key}
                className="flex items-center justify-between py-2 border-b border-[#f1f5f9]"
              >
                <div>
                  <p className="text-sm font-medium text-ink">{label}</p>
                  <p className="text-xs text-[#596e79]">{description}</p>
                </div>

                <select
                  value={value}
                  onChange={(e) =>
                    setPreferences((prev) => ({
                      ...prev,
                      [key]: e.target.value as ContactType,
                    }))
                  }
                  className="text-sm border rounded px-2 py-1"
                >
                  {options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              loading={saving}
              onClick={handleSave}
              icon={saved ? <CheckCircle2 className="w-3.5 h-3.5" /> : undefined}
            >
              {saved ? 'Saved!' : 'Save Changes'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Account / Danger zone */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-red-600">
            <Shield className="w-4 h-4" />
            Account
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-ink">Sign out</p>
              <p className="text-xs text-[#596e79]">Sign out of your Keystone account</p>
            </div>
            <Button variant="danger" size="sm" onClick={handleLogout}>
              Sign Out
            </Button>
          </div>
        </CardContent>

        {user?.source === 'manual' && (
          <CardContent>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-ink">Change Password</p>
                <p className="text-xs text-[#596e79]">Change your password</p>
              </div>
              <Button variant="danger" size="sm" onClick={handleChangePassword}>
                Change Password
              </Button>
            </div>
            {resetError && <p role="alert" className="mt-3 text-sm text-red-700">{resetError}</p>}
            {sentEmail && (
              <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
                <CheckCircle2 size={18} />
                Check your inbox for the password reset link.
              </div>
            )}
          </CardContent>
        )}
      </Card>
    </div>
  )
}
