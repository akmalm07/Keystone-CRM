import { NavLink, useNavigate } from 'react-router-dom'
import {
  LayoutDashboard,
  Users,
  Building2,
  MessageSquare,
  Settings,
  X,
} from 'lucide-react'
import { KeystoneMark } from '../KeystoneMark'
import { useAuth } from '../../hooks/useAuth'
import { cn, getInitials } from '../../lib/utils'

interface SidebarProps {
  open: boolean
  onClose: () => void
}

const navItems = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/leads', icon: Users, label: 'Leads' },
  { to: '/properties', icon: Building2, label: 'Properties' },
  { to: '/messages', icon: MessageSquare, label: 'Messages' },
]

export function Sidebar({ open, onClose }: SidebarProps) {
  const { logout, user } = useAuth()
  const navigate = useNavigate()
  const nameParts = user?.name?.trim().split(/\s+/) ?? []
  const avatarName = nameParts.length > 1 ? nameParts[0] + ' ' + nameParts.at(-1) : nameParts[0]
  const initials = avatarName ? getInitials(avatarName) : '?'

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  return (
    <aside
      className={cn(
        'atlas-sidebar fixed inset-y-0 left-0 z-30 w-60 border-r flex flex-col transition-transform duration-200 ease-in-out',
        'lg:relative lg:translate-x-0 lg:z-auto',
        open ? 'translate-x-0' : '-translate-x-full'
      )}
    >
      {/* Logo */}
      <div className="flex items-center justify-between h-[4.5rem] px-5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <KeystoneMark className="h-8 w-8 ring-1 ring-inset ring-white/20 rounded-lg" />
          <span className="atlas-wordmark text-ink">Keystone CRM</span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close navigation"
          className="lg:hidden p-1 rounded-md text-brand-dark hover:bg-brand-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto scrollbar-thin">
        <p className="px-2 mb-2 text-[10px] font-semibold text-slate-500 uppercase tracking-[.14em]">
          Main
        </p>
        {navItems.map(({ to, icon: Icon, label }) => (
          <NavLink
            key={to}
            to={to}
            onClick={onClose}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                isActive
                  ? 'atlas-nav-active'
                  : 'text-brand-dark hover:bg-brand-50'
              )
            }
          >
            <Icon className="w-4 h-4 flex-shrink-0" />
            {label}
          </NavLink>
        ))}

        <div className="pt-4">
          <p className="px-2 mb-2 text-[10px] font-semibold text-slate-500 uppercase tracking-[.14em]">
            Account
          </p>
          <NavLink
            to="/settings"
            onClick={onClose}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                isActive
                  ? 'atlas-nav-active'
                  : 'text-brand-dark hover:bg-brand-50'
              )
            }
          >
            <Settings className="w-4 h-4 flex-shrink-0" />
            Settings
          </NavLink>
        </div>
      </nav>

      {/* User footer */}
      <div className="px-3 py-3 border-t border-border flex-shrink-0">
        <div className="flex items-center gap-3 px-2 py-2">
          <div className="w-7 h-7 rounded-full bg-navy-50 flex items-center justify-center flex-shrink-0">
            <span className="text-navy-700 text-xs font-semibold">{initials}</span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-ink truncate">{user?.name}</p>
            <p className="text-[11px] text-brand-dark truncate">{user?.email}</p>
          </div>
          <button
            onClick={handleLogout}
            className="text-xs text-brand-dark hover:text-red-700"
          >
            Logout
          </button>
        </div>
      </div>
    </aside>
  )
}
