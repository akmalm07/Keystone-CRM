import React, { useEffect, useState } from 'react'
import {
  Mail,
  Building2,
  MapPin,
  Users,
  MessageSquare,
  Target,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Phone,
} from 'lucide-react'
import { cn } from '../lib/utils'
import { Button } from '../components/ui/Button'
import { Input } from '../components/ui/Input'
import { BACKEND_URL } from '../consts.ts'
import { useAuth } from '../hooks/useAuth'

/*
|--------------------------------------------------------------------------
| Types
|--------------------------------------------------------------------------
*/

type LeadsPerMonth = '0_25' | '25_50' | '50_100' | '100_plus'
type ContactMethod = 'sms' | 'email' | 'phone' | 'mix'
type TeamSize = 'just_me' | '2_5' | '6_20' | '20_plus'
type BiggestChallenge =
  | 'following_up'
  | 'too_many_leads'
  | 'leads_go_cold'
  | 'organizing_conversations'
  | 'tracking_appointments'
  | 'converting_leads'

interface OnboardingData {
  brokerage: string
  primaryMarket: string
  leadsPerMonth: LeadsPerMonth | ''
  leadSources: string[]
  leadSourceOther: string
  contactMethod: ContactMethod | ''
  teamSize: TeamSize | ''
  biggestChallenge: BiggestChallenge | ''
}

const INITIAL: OnboardingData = {
  brokerage: '',
  primaryMarket: '',
  leadsPerMonth: '',
  leadSources: [],
  leadSourceOther: '',
  contactMethod: '',
  teamSize: '',
  biggestChallenge: '',
}

// Step 0 = Gmail connect, Steps 1-5 = questions
const TOTAL_STEPS = 6

/*
|--------------------------------------------------------------------------
| Sub-components
|--------------------------------------------------------------------------
*/

function StepHeader({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode
  title: string
  subtitle?: string
}) {
  return (
    <div className="mb-8 text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-brand-100 text-brand">
        {icon}
      </div>
      <h2 className="text-2xl font-bold text-slate-900">{title}</h2>
      {subtitle && <p className="mt-2 text-sm text-slate-500">{subtitle}</p>}
    </div>
  )
}

function OptionCard({
  selected,
  onClick,
  children,
  disabled = false,
  className = '',
}: {
  selected: boolean
  onClick: () => void
  children: React.ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'w-full rounded-lg border-2 px-4 py-3 text-left text-sm font-medium transition-all',
        selected
          ? 'border-brand bg-brand-50 text-brand-dark'
          : 'border-slate-200 bg-white text-slate-700 hover:border-brand-200 hover:bg-brand-50/40',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      {children}
    </button>
  )
}

function ProgressBar({ step, total }: { step: number; total: number }) {
  const pct = Math.round((step / (total - 1)) * 100)
  return (
    <div className="mb-8">
      <div className="mb-1 flex justify-between text-xs text-slate-400">
        <span>
          Step {step + 1} of {total}
        </span>
        <span>{pct}%</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-brand transition-all duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

/*
|--------------------------------------------------------------------------
| Main Page
|--------------------------------------------------------------------------
*/

export function OnboardingPage() {
  const { refreshUser } = useAuth()

  const [step, setStep] = useState(0)
  const [data, setData] = useState<OnboardingData>(INITIAL)
  const [mailbox, setMailbox] = useState({ gmailConnected: false, outlookConnected: false, gmailAvailable: false, outlookAvailable: false })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Determine if the user signed up manually (needs Gmail connect prompt)

  // ── Load Gmail-connected state on mount ──────────────────────────────────
  // We no longer save partial onboarding answers, so there's nothing to
  // restore. We only need to know if Gmail is connected so step 0 can
  // display the right UI.
  useEffect(() => {
    async function loadGmailStatus() {
      try {
        const res = await fetch(`${BACKEND_URL}api/onboarding`, {
          credentials: 'include',
        })
        if (!res.ok) return

        const json = await res.json()
        setMailbox(json)
      } catch {
        // silently ignore — the user can still complete onboarding
      }
    }
    loadGmailStatus()
  }, [])

  // ── Helpers ──────────────────────────────────────────────────────────────

  function toggleSource(source: string) {
    setData((prev) => ({
      ...prev,
      leadSources: prev.leadSources.includes(source)
        ? prev.leadSources.filter((s) => s !== source)
        : [...prev.leadSources, source],
    }))
  }

  // Submit the entire onboarding bundle at the very end.
  async function submitAll() {
    setSaving(true)
    setError(null)
    try {
      const payload = {
        brokerage: data.brokerage,
        primaryMarket: data.primaryMarket,
        leadsPerMonth: data.leadsPerMonth,
        leadSources: data.leadSources,
        leadSourceOther: data.leadSources.includes('other')
          ? data.leadSourceOther
          : null,
        contactMethod: data.contactMethod,
        teamSize: data.teamSize,
        biggestChallenge: data.biggestChallenge,
        completed: true,
      }

      const res = await fetch(`${BACKEND_URL}api/onboarding`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error((json as { error?: string }).error ?? 'Failed to save')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
      throw err
    } finally {
      setSaving(false)
    }
  }

  async function handleNext() {
    try {
      if (step === TOTAL_STEPS - 1) {
        // Final step — submit everything as one bundle, then refresh user
        // so App.tsx routes to /dashboard via onboardComplete=true.
        await submitAll()
        await refreshUser()
        return
      }

      // All other steps just advance locally — no network calls.
      setStep((s) => s + 1)
    } catch {
      // error already surfaced by submitAll()
    }
  }

  function handleBack() {
    setStep((s) => Math.max(0, s - 1))
  }

  // ── Step 0: Gmail Connect ─────────────────────────────────────────────────
  function renderMailboxStep() {
    const mailboxResult = new URLSearchParams(window.location.search).get('mailbox')
    return (
      <div className="text-center">
        <StepHeader
          icon={<Mail size={28} />}
          title="Which email provider do you use?"
          subtitle="Sign in to your mailbox to grant Keystone permission to import lead emails and send replies."
        />
        {['failed', 'permissions', 'unavailable', 'conflict', 'cancelled'].includes(mailboxResult ?? '') && (
          <p role="alert" className="mb-4 text-sm text-red-700">
            {mailboxResult === 'conflict' ? 'This mailbox is already linked or an inbox from this provider is already connected.' :
              'Mailbox connection was incomplete. Try again or continue without connecting.'}
          </p>
        )}
        {mailboxResult === 'pending' && (
          <p role="status" className="mb-4 text-sm text-slate-600">Gmail is connected. Inbox import will retry automatically.</p>
        )}
        <div className="flex flex-wrap justify-center gap-3">
          {[
            { label: 'Gmail', provider: 'google', connected: mailbox.gmailConnected, available: mailbox.gmailAvailable },
            { label: 'Outlook', provider: 'microsoft', connected: mailbox.outlookConnected, available: mailbox.outlookAvailable },
          ].map(({ label, provider, connected, available }) => connected ? (
            <span key={provider} className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 px-4 py-3 text-sm text-emerald-700">
              <CheckCircle2 size={18} /> {label} connected
            </span>
          ) : available ? (
            <a key={provider} href={BACKEND_URL + 'auth/' + provider + '/connect'}
              className="inline-flex items-center gap-2 rounded-lg bg-ink px-4 py-3 text-sm font-semibold text-white hover:bg-ink-soft">
              <Mail size={18} /> Connect {label}
            </a>
          ) : (
            <span key={provider} className="rounded-lg border border-slate-200 px-4 py-3 text-sm text-slate-500">{label} unavailable</span>
          ))}
        </div>
        <p className="mt-4 text-sm text-slate-500">You can also connect a mailbox later in Settings.</p>
      </div>
    )
  }
  // ── Step 1: Profile ───────────────────────────────────────────────────────
  function renderProfileStep() {
    return (
      <>
        <StepHeader
          icon={<Building2 size={28} />}
          title="Tell us about yourself"
          subtitle="Help us personalize your experience."
        />

        <div className="space-y-5">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">
              What's your brokerage?
            </label>
            <Input
              type="text"
              placeholder="e.g. Keller Williams, RE/MAX…"
              value={data.brokerage}
              onChange={(e) => setData((d) => ({ ...d, brokerage: e.target.value }))}
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">
              <MapPin size={14} className="mr-1 inline" />
              Primary market
            </label>
            <Input
              type="text"
              placeholder="City, state, or ZIP code"
              icon={MapPin}
              value={data.primaryMarket}
              onChange={(e) => setData((d) => ({ ...d, primaryMarket: e.target.value }))}
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-medium text-slate-700">
              How many leads do you handle per month?
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { value: '0_25', label: '0 – 25' },
                  { value: '25_50', label: '25 – 50' },
                  { value: '50_100', label: '50 – 100' },
                  { value: '100_plus', label: '100+' },
                ] as { value: LeadsPerMonth; label: string }[]
              ).map(({ value, label }) => (
                <OptionCard
                  key={value}
                  selected={data.leadsPerMonth === value}
                  onClick={() => setData((d) => ({ ...d, leadsPerMonth: value }))}
                >
                  {label}
                </OptionCard>
              ))}
            </div>
          </div>
        </div>
      </>
    )
  }

  // ── Step 2: Lead Sources ──────────────────────────────────────────────────
  const LEAD_SOURCE_OPTIONS = [
    { value: 'zillow', label: 'Zillow' },
    { value: 'realtor', label: 'Realtor.com' },
    // { value: 'facebook_ads', label: 'Facebook Ads' },
    // { value: 'google_ads', label: 'Google Ads' },
    { value: 'website_forms', label: 'Website Forms' },
    { value: 'referrals', label: 'Referrals' },
  ]

  function renderLeadSourcesStep() {
    return (
      <>
        <StepHeader
          icon={<Target size={28} />}
          title="Where do your leads come from?"
          subtitle="Select all that apply."
        />

        <div className="space-y-2">
          {LEAD_SOURCE_OPTIONS.map(({ value, label }) => (
            <OptionCard
              key={value}
              selected={data.leadSources.includes(value)}
              onClick={() => toggleSource(value)}
            >
              <span className="flex items-center gap-2">
                <span
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    data.leadSources.includes(value)
                      ? 'border-brand bg-brand'
                      : 'border-slate-300 bg-white',
                  )}
                >
                  {data.leadSources.includes(value) && (
                    <CheckCircle2 size={10} className="text-white" />
                  )}
                </span>
                {label}
              </span>
            </OptionCard>
          ))}

          <div>
            <OptionCard
              selected={data.leadSources.includes('other')}
              onClick={() => toggleSource('other')}
            >
              <span className="flex items-center gap-2">
                <span
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    data.leadSources.includes('other')
                      ? 'border-brand bg-brand'
                      : 'border-slate-300 bg-white',
                  )}
                >
                  {data.leadSources.includes('other') && (
                    <CheckCircle2 size={10} className="text-white" />
                  )}
                </span>
                Other
              </span>
            </OptionCard>
            {data.leadSources.includes('other') && (
              <div className="mt-2">
                <Input
                  type="text"
                  maxLength={50}
                  placeholder="Describe your source (max 50 chars)"
                  value={data.leadSourceOther}
                  onChange={(e) =>
                    setData((d) => ({ ...d, leadSourceOther: e.target.value }))
                  }
                />
              </div>
            )}
          </div>
        </div>
      </>
    )
  }

  // ── Step 3: Contact Method ────────────────────────────────────────────────
  function renderContactMethodStep() {
    const options: { value: ContactMethod; label: string; note?: string }[] = [
      { value: 'sms', label: 'SMS first' },
      { value: 'email', label: 'Email first' },
      {
        value: 'phone',
        label: 'Phone call first',
        note: '📞 Automated phone calls are coming soon — not yet supported.',
      },
      { value: 'mix', label: 'Mix of all three' },
    ]

    return (
      <>
        <StepHeader
          icon={<MessageSquare size={28} />}
          title="How do you usually contact leads?"
          subtitle="Choose your preferred first-touch channel."
        />

        <div className="space-y-2">
          {options.map(({ value, label, note }) => (
            <div key={value}>
              <OptionCard
                selected={data.contactMethod === value}
                onClick={() => setData((d) => ({ ...d, contactMethod: value }))}
                disabled={value === 'phone'}
              >
                <span className="flex items-center gap-2">
                  {value === 'phone' && (
                    <Phone size={14} className="shrink-0 text-slate-400" />
                  )}
                  {label}
                  {value === 'phone' && (
                    <span className="ml-auto rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700">
                      Coming soon
                    </span>
                  )}
                </span>
              </OptionCard>
              {note && value === 'phone' && (
                <p className="mt-1 px-1 text-xs text-slate-400">{note}</p>
              )}
            </div>
          ))}
        </div>
      </>
    )
  }

  // ── Step 4: Team Size ─────────────────────────────────────────────────────
  function renderTeamSizeStep() {
    const options: { value: TeamSize; label: string }[] = [
      { value: 'just_me', label: 'Just me' },
      { value: '2_5', label: '2 – 5 agents' },
      { value: '6_20', label: '6 – 20 agents' },
      { value: '20_plus', label: '20+ agents' },
    ]

    return (
      <>
        <StepHeader icon={<Users size={28} />} title="What's your team size?" />

        <div className="space-y-2">
          {options.map(({ value, label }) => (
            <OptionCard
              key={value}
              selected={data.teamSize === value}
              onClick={() => setData((d) => ({ ...d, teamSize: value }))}
            >
              {label}
            </OptionCard>
          ))}
        </div>
      </>
    )
  }

  // ── Step 5: Biggest Challenge ─────────────────────────────────────────────
  function renderChallengeStep() {
    const options: { value: BiggestChallenge; label: string }[] = [
      { value: 'following_up', label: 'Following up fast enough' },
      { value: 'too_many_leads', label: 'Too many leads' },
      { value: 'leads_go_cold', label: 'Leads go cold' },
      { value: 'organizing_conversations', label: 'Organizing conversations' },
      { value: 'tracking_appointments', label: 'Tracking appointments' },
      { value: 'converting_leads', label: 'Converting more leads' },
    ]

    return (
      <>
        <StepHeader
          icon={<Target size={28} />}
          title="What's your biggest challenge today?"
          subtitle="We'll tailor the experience to help you most."
        />

        <div className="space-y-2">
          {options.map(({ value, label }) => (
            <OptionCard
              key={value}
              selected={data.biggestChallenge === value}
              onClick={() => setData((d) => ({ ...d, biggestChallenge: value }))}
            >
              {label}
            </OptionCard>
          ))}
        </div>
      </>
    )
  }

  // ── Advance guard ─────────────────────────────────────────────────────────
  // Every step now requires its answers to be filled in before the user can
  // advance, since we no longer save partial data — the final submit must
  // include everything.
  function canAdvance(): boolean {
    if (step === 0) return true

    if (step === 1) {
      return !!data.brokerage.trim() && !!data.primaryMarket.trim() && !!data.leadsPerMonth
    }

    if (step === 2) {
      if (data.leadSources.length === 0) return false
      // If "other" is chosen, require a description.
      if (data.leadSources.includes('other') && !data.leadSourceOther.trim()) {
        return false
      }
      return true
    }

    if (step === 3) {
      return !!data.contactMethod && data.contactMethod !== 'phone'
    }

    if (step === 4) return !!data.teamSize
    if (step === 5) return !!data.biggestChallenge

    return true
  }

  const isLastStep = step === TOTAL_STEPS - 1

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="flex min-h-screen items-center justify-center bg-paper px-4 py-8 sm:py-12">
      <div className="grid w-full max-w-4xl gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <aside className="rounded-xl border border-border bg-brand-50 p-5">
          <h1 className="mb-4 text-2xl font-semibold text-ink">Workspace setup</h1>
          <ProgressBar step={step} total={TOTAL_STEPS} />
          <ol className="hidden space-y-2 lg:block">
            {['Email provider', 'Profile', 'Lead sources', 'Contact method', 'Team size', 'Biggest challenge'].map((label, index) => (
              <li key={label} aria-current={index === step ? 'step' : undefined}
                className={index === step ? 'rounded-md bg-brand-100 px-3 py-2 text-sm font-semibold text-ink' : 'px-3 py-2 text-sm text-brand-dark'}>{label}</li>
            ))}
          </ol>
        </aside>
        <div className="rounded-xl border border-border bg-white p-5 sm:p-8">

          {step === 0 && renderMailboxStep()}
          {step === 1 && renderProfileStep()}
          {step === 2 && renderLeadSourcesStep()}
          {step === 3 && renderContactMethodStep()}
          {step === 4 && renderTeamSizeStep()}
          {step === 5 && renderChallengeStep()}

          {error && (
            <p className="mt-4 rounded-lg bg-red-50 px-4 py-2 text-sm text-red-600">
              {error}
            </p>
          )}

          <div className="mt-8 flex items-center justify-between gap-3">
            {step > 0 ? (
              <button
                type="button"
                onClick={handleBack}
                className="flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700"
              >
                <ChevronLeft size={16} />
                Back
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-3">
              <Button
                onClick={handleNext}
                loading={saving}
                disabled={!canAdvance() || saving}
                icon={
                  isLastStep
                    ? <CheckCircle2 size={16} />
                    : <ChevronRight size={16} />
                }
              >
                {saving ? 'Saving…' : isLastStep ? 'Finish setup' :
                  step === 0 && !mailbox.gmailConnected && !mailbox.outlookConnected ? 'Continue without email' : 'Continue'}
              </Button>
            </div>
          </div>
        </div>

        <p className="text-center text-xs text-brand-dark lg:col-start-2">
          You can update these choices in Settings.
        </p>
      </div>
    </div>
  )
}
