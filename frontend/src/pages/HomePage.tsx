import { Link } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { ArrowRight, MapPin, MessagesSquare, Building2 } from 'lucide-react'
import { PublicBrand, publicPrimary, publicSecondary } from '../components/public/PublicBrand'

const PropertyMap = lazy(() => import('../components/public/PropertyMap').then(module => ({ default: module.PropertyMap })))

export default function HomePage() {
  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="atlas-header mx-auto flex max-w-7xl items-center justify-between gap-5 px-6 py-5 lg:px-8">
        <PublicBrand />
        <nav className="hidden items-center gap-7 text-sm font-medium text-brand-dark sm:flex" aria-label="Explore Keystone">
          <a href="#integrations-title">Lead sources</a>
          <a href="#property-map-title">Property map</a>
          <Link to="/demo">Demo</Link>
        </nav>
        <Link to="/login" className={publicSecondary}>Sign in</Link>
      </header>

      <main>
        <section className="atlas-intro mx-auto max-w-7xl px-6 pb-12 pt-8 lg:px-8 lg:pt-12" aria-label="Introduction">
          <div className="atlas-cover">
            <div className="atlas-copy">
            <h1 className="atlas-title">
              Keep every opportunity moving.
            </h1>
            <p className="mt-6 max-w-lg text-base leading-7 text-brand-dark sm:text-lg">Keystone brings leads, conversations, and property context into one workspace, so follow-up stays personal.</p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link to="/demo" className={publicPrimary}>Try the interactive demo <ArrowRight size={16} aria-hidden="true" /></Link>
              <Link to="/login?mode=signup" className={publicSecondary}>Create an account</Link>
            </div>
            </div>
            <figure className="atlas-photo">
              <img src="/intro-home.webp" alt="A stone and timber home framed by mature trees" fetchPriority="high" />
              <figcaption><MapPin size={15} aria-hidden="true" /> Property context, from inquiry to showing</figcaption>
            </figure>
          </div>
          <nav className="atlas-index" aria-label="Workspace features">
            <Link to="/demo"><MessagesSquare size={19} aria-hidden="true" /> Email and SMS <ArrowRight size={16} aria-hidden="true" /></Link>
            <a href="#integrations-title"><Building2 size={19} aria-hidden="true" /> Lead sources <ArrowRight size={16} aria-hidden="true" /></a>
            <a href="#property-map-title"><MapPin size={19} aria-hidden="true" /> Property map <ArrowRight size={16} aria-hidden="true" /></a>
          </nav>
        </section>

        <section className="border-y border-slate-200 bg-white" aria-labelledby="integrations-title">
          <div className="mx-auto grid max-w-7xl gap-8 px-6 py-14 lg:grid-cols-[.85fr_1.15fr] lg:gap-14 lg:px-8">
            <div>
              <h2 id="integrations-title" className="text-balance text-4xl font-semibold leading-[1.02] tracking-[-.04em] sm:text-5xl lg:text-6xl">
                From listing inquiry <span className="block text-slate-600">to Keystone.</span>
              </h2>
              <p className="mt-3 max-w-md leading-7 text-slate-700">Connect your lead sources through Zapier so new inquiries land in your workspace, ready for review.</p>
              <Link to="/login?mode=signup" className="mt-5 inline-flex items-center gap-2 text-sm font-semibold underline underline-offset-4">Create an account <ArrowRight size={15} aria-hidden="true" /></Link>
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              <div className="border-t border-slate-200 pt-5">
                <h3><img src="/zillow-logo.png" alt="Zillow" className="h-7 w-auto max-w-full object-contain object-left" /></h3>
                <p className="mt-4 text-sm leading-6 text-slate-700">Send new Premier Agent leads to Keystone using the Zillow Tech Connect trigger in Zapier.</p>
              </div>
              <div className="border-t border-slate-200 pt-5">
                <h3><img src="/streeteasy-logo.png" alt="StreetEasy" className="h-7 w-auto max-w-full object-contain object-left" /></h3>
                <p className="mt-4 text-sm leading-6 text-slate-700">Forward StreetEasy lead emails to Zapier’s email parser to capture the contact and listing details.</p>
              </div>
            </div>
          </div>
        </section>

        <section className="relative isolate min-h-[40rem] overflow-hidden border-t border-slate-200 bg-slate-100 lg:flex lg:min-h-[32rem] lg:items-center" aria-labelledby="property-map-title">
          <Suspense fallback={<div className="absolute inset-0 bg-slate-200" role="status" aria-label="Loading property map" />}>
            <PropertyMap />
          </Suspense>
          <div className="pointer-events-none relative mx-auto w-full max-w-7xl px-6 py-12 lg:px-8">
            <div className="atlas-map-caption max-w-md lg:max-w-[28rem]">
              <h2 id="property-map-title" className="text-4xl font-semibold leading-[1.06] tracking-[-.04em] sm:text-5xl">
                You manage the properties. We handle the leads.
              </h2>
              <p className="mt-5 max-w-lg text-lg leading-8 text-slate-600">Bring new inquiries, property details, and follow-ups into one place, from the first question to the showing.</p>
            </div>
          </div>
        </section>

        <section className="atlas-blue-panel text-white" aria-labelledby="context-title">
          <div className="mx-auto grid max-w-7xl gap-10 px-6 py-16 lg:grid-cols-2 lg:items-center lg:gap-20 lg:px-8 lg:py-24">
            <div>
              <h2 id="context-title" className="max-w-xl text-4xl font-semibold leading-[1.06] tracking-[-.04em] sm:text-5xl">Replies grounded in what you share.</h2>
              <p className="mt-6 max-w-lg text-lg leading-8 text-slate-300">Keystone uses the details you provide about yourself, your leads, and your properties, along with the conversation, to help prepare a more personal reply.</p>
              <p className="mt-4 max-w-lg leading-7 text-slate-300">You stay in control: review, edit, or dismiss the AI draft before sending.</p>
              <Link to="/demo" className="mt-7 inline-flex items-center gap-2 font-semibold text-brand-light underline underline-offset-4">See it in the demo <ArrowRight size={16} aria-hidden="true" /></Link>
            </div>
            <div className="rounded-xl bg-white p-6 text-ink shadow-lg sm:p-8">
              <p className="text-sm font-semibold text-slate-500">An example conversation</p>
              <p className="mt-4 text-lg font-medium leading-7">“Is the home on Oak Street still available? Could we see it this weekend?”</p>
              <div className="mt-6 border-t border-slate-200 pt-5">
                <p className="text-sm font-semibold text-brand-dark">Information you’ve provided</p>
                <ul className="mt-3 space-y-2 text-sm leading-6 text-slate-600">
                  <li>Your name and brokerage: Alex Morgan, Oak Realty</li>
                  <li>Your note: the buyer is looking for a home with a garden</li>
                  <li>Listing details and conversation history</li>
                </ul>
              </div>
              <div className="mt-5 rounded-lg bg-paper p-4">
                <p className="text-sm font-semibold">A draft, ready for your review</p>
                <p className="mt-2 text-sm leading-6 text-slate-600">“Thanks for asking about the Oak Street home! I’d be happy to help arrange a showing so you can see the garden. What time this weekend works for you?<br /><br />Alex Morgan<br />Oak Realty”</p>
              </div>
            </div>
          </div>
        </section>


      </main>

      <footer className="mx-auto flex max-w-7xl flex-col gap-3 px-6 py-8 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between lg:px-8">
        <p>© {new Date().getFullYear()} Keystone CRM</p>
        <div className="flex gap-4"><Link to="/terms" className="hover:text-slate-800">Terms</Link><Link to="/privacy" className="hover:text-slate-800">Privacy</Link></div>
      </footer>
    </div>
  )
}
