import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AppLayout } from './components/layout/AppLayout'
import { LoginPage } from './pages/LoginPage'
import { GoogleCallbackPage } from './pages/GoogleCallbackPage'
import { DashboardPage } from './pages/DashboardPage'
import { LeadsPage } from './pages/LeadsPage'
import { LeadDetailPage } from './pages/LeadDetailPage'
import { PropertiesPage } from './pages/PropertiesPage'
import { MessagesPage } from './pages/MessagesPage'
import { SettingsPage } from './pages/SettingsPage'
import { OnboardingPage } from './pages/OnboardingPage'
import { ChangePasswordPage } from './pages/ChangePasswordPage'
import { ConfirmEmailPage } from './pages/ConfirmEmailPage'
import HomePage from './pages/HomePage' // New
import TermsOfServicePage from './pages/TermsOfServicePage' // New
import PrivacyPolicyPage from './pages/PrivacyPolicyPage' // New
import { useAuth } from './hooks/useAuth'
import { DashboardCacheProvider } from './context/DashboardCacheContext'
import DemoPage from './pages/DemoPage'

function App() {
  const { isAuthenticated, user, initializing } = useAuth()
  const location = useLocation()

  if (location.pathname === '/demo') return <DemoPage />
  if (location.pathname === '/confirm-email') return <ConfirmEmailPage />
  if (location.pathname === '/request-access') return <Navigate to="/login?mode=signup" replace />

  if (location.pathname === '/google/callback') {
    return (
      <Routes>
        <Route path="/google/callback" element={<GoogleCallbackPage />} />
      </Routes>
    )
  }

  // The change-password page must be accessible without authentication
  // since the user is arriving from an email link and may not be logged in.
  if (location.pathname === '/change-password') {
    return (
      <Routes>
        <Route path="/change-password" element={<ChangePasswordPage />} />
      </Routes>
    )
  }

  // Show loading spinner while checking auth status
  if (initializing) {
    return (
      <div className="min-h-screen bg-[#f9fafb] flex items-center justify-center">
        <svg className="w-8 h-8 animate-spin text-brand-dark" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
        </svg>
      </div>
    )
  }

  if (!isAuthenticated) {
    return (
      <Routes>
        <Route path="/" element={<HomePage />} /> {/* New */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/google/callback" element={<GoogleCallbackPage />} />
        <Route path="/terms" element={<TermsOfServicePage />} /> {/* New */}
        <Route path="/privacy" element={<PrivacyPolicyPage />} /> {/* New */}
        <Route path="*" element={<Navigate to="/" replace />} /> {/* Redirect to home */}
      </Routes>
    )
  }

  // Authenticated but onboarding not complete
  if (user && !user.onboardComplete) {
    return (
      <Routes>
        <Route path="/onboard" element={<OnboardingPage />} />
        <Route path="*" element={<Navigate to="/onboard" replace />} />
      </Routes>
    )
  }

  return (
    <Routes>
      <Route path="/home" element={<HomePage />} />
      <Route path="/terms" element={<TermsOfServicePage />} /> {/* New */}
      <Route path="/privacy" element={<PrivacyPolicyPage />} /> {/* New */}

      <Route path="/" element={<DashboardCacheProvider key={user?.id}><AppLayout /></DashboardCacheProvider>}>

        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="leads" element={<LeadsPage />} />
        <Route path="leads/:id" element={<LeadDetailPage />} />
        <Route path="properties" element={<PropertiesPage />} />
        <Route path="messages" element={<MessagesPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>

      <Route path="/login" element={<Navigate to="/dashboard" replace />} />
      <Route path="/google/callback" element={<GoogleCallbackPage />} />
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  )
}

export default App
