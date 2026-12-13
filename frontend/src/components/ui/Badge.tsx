import { cn } from '../../lib/utils'

type BadgeVariant = 'default' | 'success' | 'warning' | 'danger' | 'muted' | 'accent'

interface BadgeProps {
  children: React.ReactNode
  variant?: BadgeVariant
  className?: string
}

const variantStyles: Record<BadgeVariant, string> = {
  default: 'bg-[#f7f5ef] text-[#475569] border border-[#d9e0df]',
  success: 'bg-emerald-50 text-emerald-700 border border-emerald-100',
  warning: 'bg-stone-50 text-stone-700 border border-stone-100',
  danger: 'bg-red-50 text-red-600 border border-red-100',
  muted: 'bg-[#f7f5ef] text-[#596e79] border border-[#d9e0df]',
  accent: 'bg-brand-50 text-brand-dark border border-brand-100',
}

export function Badge({ children, variant = 'default', className }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium',
        variantStyles[variant],
        className
      )}
    >
      {children}
    </span>
  )
}

export function LeadStatusBadge({ status }: { status: string }) {
  const config: Record<string, { label: string; variant: BadgeVariant }> = {
    new: { label: 'New', variant: 'accent' },
    active: { label: 'Active', variant: 'success' },
    cold: { label: 'Cold', variant: 'muted' },
    converted: { label: 'Converted', variant: 'success' },
    opted_out: { label: 'Opted Out', variant: 'danger' },
  }
  const { label, variant } = config[status] ?? { label: status, variant: 'default' }
  return <Badge variant={variant}>{label}</Badge>
}
