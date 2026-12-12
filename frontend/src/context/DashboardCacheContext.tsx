import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react'
import { BACKEND_URL } from '../consts'
import type { RawDashboardData } from '../lib/dashboardTransformer'
import type { Property, Message } from '../services/api'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const REFRESH_INTERVAL_MS = 60 * 1000

async function fetchDashboard(since: string): Promise<RawDashboardData> {
  
  const url = `${BACKEND_URL}api/dashboard?since=${since}`
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`)
  return res.json()
}

async function fetchProperties(): Promise<Property[]> {
  const res = await fetch(`${BACKEND_URL}api/properties`, { credentials: 'include' })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`)
  return res.json()
}

async function fetchMessages(): Promise<Message[]> {
  const res = await fetch(`${BACKEND_URL}api/messages`, { credentials: 'include' })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`)
  return res.json()
}

// ---------------------------------------------------------------------------
// Context shape
// ---------------------------------------------------------------------------

interface DashboardCacheContextValue {
  // Dashboard
  cache: RawDashboardData | null
  cachedAt: number | null
  loading: boolean
  error: string | null
  reload: () => Promise<void>

  // Properties
  properties: Property[]
  propertiesLoading: boolean
  propertiesError: string | null

  // Messages
  messages: Message[]
  messagesLoading: boolean
  messagesError: string | null

  // Optimistic update helpers
  addProperty: (property: Property) => void
  updateProperty: (property: Property) => void
  removeProperty: (id: string | number) => void

  addLead: (lead: RawDashboardData['leads'][number]) => void
  updateLead: (lead: RawDashboardData['leads'][number]) => void
  removeLead: (id: number) => void
}

const DashboardCacheContext = createContext<DashboardCacheContextValue>({
  cache: null,
  cachedAt: null,
  loading: true,
  error: null,
  reload: async () => {},

  properties: [],
  propertiesLoading: true,
  propertiesError: null,

  messages: [],
  messagesLoading: true,
  messagesError: null,

  addProperty:    () => {},
  updateProperty: () => {},
  removeProperty: () => {},

  addLead:    () => {},
  updateLead: () => {},
  removeLead: () => {},
})

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function DashboardCacheProvider({ children }: { children: React.ReactNode }) {
  const [cache, setCache] = useState<RawDashboardData | null>(null)
  const [cachedAt, setCachedAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [properties, setProperties] = useState<Property[]>([])
  const [propertiesLoading, setPropertiesLoading] = useState(true)
  const [propertiesError, setPropertiesError] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [messagesLoading, setMessagesLoading] = useState(true)
  const [messagesError, setMessagesError] = useState<string | null>(null)

  // ── Apply dashboard cache ────────────────────────────────────────────────
  const applyDashCache = useCallback((data: RawDashboardData) => {
    const now = Date.now()
    setCache(data)
    setCachedAt(now)
  }, [])

  // ── Full load — dashboard ────────────────────────────────────────────────
  const doInitialLoad = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchDashboard('1m')
      applyDashCache(data)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard')
    } finally {
      setLoading(false)
    }
  }, [applyDashCache])

  // ── Full load — properties ───────────────────────────────────────────────
  const doLoadProperties = useCallback(async () => {
    setPropertiesLoading(true)
    setPropertiesError(null)
    try {
      const data = await fetchProperties()
      setProperties(data)
    } catch (err: unknown) {
      setPropertiesError(err instanceof Error ? err.message : 'Failed to load properties')
    } finally {
      setPropertiesLoading(false)
    }
  }, [])

  // ── Full load — messages ─────────────────────────────────────────────────
  const doLoadMessages = useCallback(async () => {
    setMessagesLoading(true)
    setMessagesError(null)
    try {
      const data = await fetchMessages()
      setMessages(data)
    } catch (err: unknown) {
      setMessagesError(err instanceof Error ? err.message : 'Failed to load messages')
    } finally {
      setMessagesLoading(false)
    }
  }, [])

  // ── Public reload (manual) ───────────────────────────────────────────────
  const reload = useCallback(async () => {
    await Promise.all([doInitialLoad(), doLoadProperties(), doLoadMessages()])
  }, [doInitialLoad, doLoadProperties, doLoadMessages])

  useEffect(() => {
    void reload()
    const timer = setInterval(() => {
      void fetchDashboard('1m').then(applyDashCache).catch(() => {})
      void fetchProperties().then(setProperties).catch(() => {})
      void fetchMessages().then(setMessages).catch(() => {})
    }, REFRESH_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [applyDashCache, reload])

  // ── Optimistic: add property ─────────────────────────────────────────────
  const addProperty = useCallback((property: Property) => {
    setProperties((prev) => {
      const updated = [property, ...prev]
      return updated
    })
    setCache((prev) => {
      if (!prev) return prev
      const updated = { ...prev, totalProperties: prev.totalProperties + 1 }
      return updated
    })
  }, [])

  // ── Optimistic: update property ──────────────────────────────────────────
  const updateProperty = useCallback((property: Property) => {
    setProperties((prev) => {
      const updated = prev.map((p) => String(p.id) === String(property.id) ? property : p)
      return updated
    })
  }, [])

  // ── Optimistic: remove property ──────────────────────────────────────────
  const removeProperty = useCallback((id: string | number) => {
    setProperties((prev) => {
      const updated = prev.filter((p) => String(p.id) !== String(id))
      return updated
    })
    setCache((prev) => {
      if (!prev) return prev
      const updated = { ...prev, totalProperties: Math.max(0, prev.totalProperties - 1) }
      return updated
    })
    void reload()
  }, [reload])

  // ── Optimistic: add lead ─────────────────────────────────────────────────
  const addLead = useCallback((lead: RawDashboardData['leads'][number]) => {
    setCache((prev) => {
      if (!prev) return prev
      const updated: RawDashboardData = {
        ...prev,
        totalLeads: prev.totalLeads + 1,
        leads: [lead, ...(prev.leads ?? [])],
      }
      return updated
    })
  }, [])

  // ── Optimistic: update lead ──────────────────────────────────────────────
  const updateLead = useCallback((lead: RawDashboardData['leads'][number]) => {
    setCache((prev) => {
      if (!prev) return prev
      const updated: RawDashboardData = {
        ...prev,
        leads: (prev.leads ?? []).map((l) => l.id === lead.id ? lead : l),
      }
      return updated
    })
  }, [])

  // ── Optimistic: remove lead ──────────────────────────────────────────────
  const removeLead = useCallback((id: number) => {
    setCache((prev) => {
      if (!prev) return prev
      const updated: RawDashboardData = {
        ...prev,
        totalLeads: Math.max(0, prev.totalLeads - 1),
        leads: (prev.leads ?? []).filter((l) => l.id !== id),
      }
      return updated
    })
    void reload()
  }, [reload])

  return (
    <DashboardCacheContext.Provider
      value={{
        cache,
        cachedAt,
        loading,
        error,
        reload,
        properties,
        propertiesLoading,
        propertiesError,
        messages,
        messagesLoading,
        messagesError,
        addProperty,
        updateProperty,
        removeProperty,
        addLead,
        updateLead,
        removeLead,
      }}
    >
      {children}
    </DashboardCacheContext.Provider>
  )
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useDashboardCache() {
  return useContext(DashboardCacheContext)
}
