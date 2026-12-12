import { CircleDot } from 'lucide-react'
import type { Lead } from './types'

export function LeadReadyIndicator({ lead }: { lead: Lead }) {
  const isReady = lead.status === 'ready'
  const color   = isReady ? 'text-emerald-500' : 'text-red-500'
  const tooltip = isReady ? 'Lead is ready' : 'Lead is not ready'
  return (
    <div className={`flex items-center gap-1 ${color}`} title={tooltip}>
      <CircleDot className="w-3 h-3 fill-current" />
    </div>
  )
}
