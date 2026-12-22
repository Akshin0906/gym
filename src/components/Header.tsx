import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { ChevronLeft, MessageCircle, Settings } from 'lucide-react'

interface HeaderProps {
  title: string
  subtitle?: ReactNode
  back?: string | boolean
  right?: ReactNode
}

export function Header({ title, subtitle, back, right }: HeaderProps) {
  const navigate = useNavigate()
  const showBack = back !== undefined && back !== false
  return (
    <header className="app-header">
      <div className={showBack ? 'header-row header-detail' : 'header-row'}>
        {showBack && (
          <button
            type="button"
            aria-label="Back"
            onClick={() =>
              typeof back === 'string' ? navigate(back) : navigate(-1)
            }
            className="header-button header-back"
          >
            <ChevronLeft size={25} />
          </button>
        )}
        <div className="header-title">
          <h1>{title}</h1>
          {typeof subtitle === 'string' ? <p>{subtitle}</p> : subtitle}
        </div>
        {right && <div className="header-actions">{right}</div>}
      </div>
    </header>
  )
}

export function SettingsLink() {
  return (
    <Link to="/settings" aria-label="Settings" className="header-button">
      <Settings size={23} />
    </Link>
  )
}

export function CoachLink({
  sessionId,
  className = 'header-button',
  children,
}: {
  sessionId?: string
  className?: string
  children?: ReactNode
}) {
  const search = sessionId
    ? `?sessionId=${encodeURIComponent(sessionId)}&returnTo=${encodeURIComponent('/workout')}`
    : ''
  return (
    <Link to={`/coach${search}`} aria-label="Open Coach" className={className}>
      <MessageCircle size={21} />
      {children}
    </Link>
  )
}
