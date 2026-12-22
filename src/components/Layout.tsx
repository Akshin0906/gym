import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react'
import { Link, useLocation } from 'react-router'
import { primeAudio } from '../lib/audio'
import { installAppViewportSizing } from '../lib/visualViewport'
import { RestTimerBar } from './RestTimerBar'

const TABS = [
  { to: '/', label: 'Today' },
  { to: '/library', label: 'Library' },
  { to: '/programs', label: 'Programs' },
  { to: '/history', label: 'History' },
  { to: '/stats', label: 'Stats' },
]

function Barbell({ size = 26 }) {
  return (
    <svg
      viewBox="0 0 28 24"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="1" y="7" width="3" height="10" rx="1.3" />
      <rect x="5" y="4" width="5" height="16" rx="1.8" />
      <rect x="10" y="10.2" width="8" height="3.6" rx="1" />
      <rect x="18" y="4" width="5" height="16" rx="1.8" />
      <rect x="24" y="7" width="3" height="10" rx="1.3" />
    </svg>
  )
}
function TabIcon({ i }: { i: number }) {
  if (i === 1) return <Barbell />
  return (
    <svg
      viewBox="0 0 26 24"
      width="25"
      height="24"
      fill="currentColor"
      aria-hidden="true"
    >
      {i === 0 ? (
        <>
          <path d="M4 11L13 3.8L22 11V20.5Q22 22 20.5 22H15.5V15.7Q15.5 14.5 14.3 14.5H11.7Q10.5 14.5 10.5 15.7V22H5.5Q4 22 4 20.5Z" />
          <path
            d="M1.5 11L12 2.2Q13 1.3 14 2.2L24.5 11"
            stroke="currentColor"
            strokeWidth="2.35"
            strokeLinecap="round"
            fill="none"
          />
        </>
      ) : i === 2 ? (
        <>
          <rect x="8" y="1" width="10" height="4" rx="2" />
          <path
            fillRule="evenodd"
            d="M6.8 3.3Q7 6.4 10 6.4H16Q19 6.4 19.2 3.3Q23 3.3 23 7V20Q23 23 20 23H6Q3 23 3 20V7Q3 3.3 6.8 3.3ZM7 10V11.8H19V10ZM7 15V16.8H16V15Z"
          />
        </>
      ) : i === 3 ? (
        <>
          <rect x="2" y="4" width="22" height="18" rx="4" />
          <path
            d="M7 2V5M19 2V5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2.6"
          />
          <path
            d="M2 9H24M7 13H10M12 13H15M17 13H20M7 17H10M12 17H15"
            stroke="var(--inverse)"
            strokeWidth="2"
          />
        </>
      ) : (
        <>
          <rect x="1" y="12" width="6.5" height="10" rx="1.7" />
          <rect x="9.7" y="7.5" width="6.5" height="14.5" rx="1.7" />
          <rect x="18.4" y="2" width="6.5" height="20" rx="1.7" />
        </>
      )}
    </svg>
  )
}
const HIDE_TAB_BAR_PREFIXES = ['/workout', '/coach']

function activeTabIndex(pathname: string): number {
  if (pathname.startsWith('/library')) return 1
  if (pathname.startsWith('/programs')) return 2
  if (pathname.startsWith('/history')) return 3
  if (pathname.startsWith('/stats')) return 4
  if (pathname === '/' || pathname === '') return 0
  return -1
}

function routeTitle(pathname: string): string {
  if (pathname === '/') return 'Today'
  if (pathname === '/library/new') return 'New exercise'
  if (pathname.startsWith('/library/') && pathname.endsWith('/history')) {
    return 'Exercise history'
  }
  if (pathname.startsWith('/library/')) return 'Edit exercise'
  if (pathname === '/library') return 'Exercise library'
  if (pathname.startsWith('/programs/')) return 'Edit program'
  if (pathname === '/programs') return 'Programs'
  if (pathname.startsWith('/history/')) return 'Workout details'
  if (pathname === '/history') return 'Workout history'
  if (pathname === '/stats') return 'Stats'
  if (pathname === '/settings/ai-memory') return 'AI Memory'
  if (pathname === '/settings') return 'Settings'
  if (pathname === '/coach') return 'Coach'
  if (pathname === '/workout') return 'Workout in progress'
  if (pathname.startsWith('/preview/')) return 'Workout preview'
  return 'Page not found'
}

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const hideTabs = HIDE_TAB_BAR_PREFIXES.some((p) => pathname.startsWith(p))
  const isCoach = pathname.startsWith('/coach')
  const idx = useMemo(() => activeTabIndex(pathname), [pathname])
  const mainRef = useRef<HTMLElement>(null)
  const title = useMemo(() => routeTitle(pathname), [pathname])

  useEffect(() => {
    // Persistent (not once) so the AudioContext is re-resumed on every tap.
    // iOS suspends it on background; a one-shot prime would go silent after that.
    const handler = () => primeAudio()
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [])

  useLayoutEffect(() => installAppViewportSizing(), [])

  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0
  }, [pathname])

  useEffect(() => {
    document.title = `${title} · Workout Tracker`
    const frame = window.requestAnimationFrame(() => mainRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [pathname, title])

  return (
    <div
      data-app-shell
      className="absolute inset-x-0 top-0 flex flex-col overflow-hidden"
      style={{
        height: 'var(--app-viewport-height)',
        transform: 'translate3d(0, var(--app-viewport-top), 0)',
      }}
    >
      <a
        href="#main-content"
        className="absolute left-3 top-3 z-[100] -translate-y-24 rounded-lg bg-[var(--color-accent)] px-3 py-2 font-semibold text-black transition-transform focus:translate-y-0"
      >
        Skip to content
      </a>
      <main
        ref={mainRef}
        id="main-content"
        tabIndex={-1}
        aria-label={title}
        className={`flex-1 min-h-0 ${hideTabs ? '' : 'with-tabs'} ${
          isCoach ? 'overflow-hidden' : 'overflow-y-auto overscroll-y-contain'
        }`}
      >
        {children}
      </main>
      <RestTimerBar coachMode={isCoach} />
      {!hideTabs && (
        <nav aria-label="Primary" className="app-dock">
          <div className="app-tabs">
            {TABS.map((tab, i) => (
              <Link
                key={tab.to}
                to={tab.to}
                aria-current={idx === i ? 'page' : undefined}
              >
                <TabIcon i={i} />
                <span>{tab.label}</span>
              </Link>
            ))}
          </div>
        </nav>
      )}
    </div>
  )
}
