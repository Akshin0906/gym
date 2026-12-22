import { useEffect, useState } from 'react'
import { addDays, startOfDay } from 'date-fns'

// Installed apps can stay open overnight or resume after several days.
export function useLocalDay() {
  const [day, setDay] = useState(() => startOfDay(Date.now()).getTime())
  useEffect(() => {
    const update = () => setDay(startOfDay(Date.now()).getTime())
    const nextDay = addDays(day, 1).getTime()
    const timeout = window.setTimeout(update, nextDay - Date.now())
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', update)
    }
  }, [day])
  return day
}
