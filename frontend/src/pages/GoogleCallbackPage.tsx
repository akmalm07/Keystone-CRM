import { useEffect, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { KeystoneMark } from '../components/KeystoneMark'
import { useAuth } from '../hooks/useAuth'

export function GoogleCallbackPage() {
  const navigate = useNavigate()
  const { refreshUser } = useAuth()
  const [searchParams] = useSearchParams()
  const firstTime = searchParams.get('firstTime') === 'true'
  const ran = useRef(false)

  useEffect(() => {
    if (ran.current) return
    ran.current = true
    void refreshUser().then(ok => {
      const destination = firstTime ? '/onboard' : '/dashboard'
      navigate(ok ? destination : '/login', { replace: true })
    })
  }, [firstTime, navigate, refreshUser])

  return (
    <div className="min-h-screen bg-[#f9fafb] flex flex-col items-center justify-center gap-4">
      <KeystoneMark />
      <div className="flex items-center gap-2 text-sm text-[#475569]">
        <svg className="w-4 h-4 animate-spin text-brand-dark" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
        </svg>
        Signing you in…
      </div>
    </div>
  )
}
