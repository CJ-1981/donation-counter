import { useState, useRef, useCallback, useEffect } from 'react'
import CashCounterPage from './pages/CashCounterPage'
import DonationTrackerPage from './pages/DonationTrackerPage'
import { Tabs } from './components/Tabs'

const SWIPE_MIN_THRESHOLD = 90
const SWIPE_MAX_THRESHOLD = 130
const SWIPE_VIEWPORT_RATIO = 0.25
const SWIPE_LOCK_DISTANCE = 16
const SWIPE_HORIZONTAL_RATIO = 1.6

function App() {
  const [activeTab, setActiveTab] = useState<'cash-counter' | 'donation-tracker'>('cash-counter')
  const touchStartX = useRef<number | null>(null)
  const touchStartY = useRef<number | null>(null)
  const isSwiping = useRef(false)
  const isVerticalScroll = useRef(false)
  const touchStartCanScrollLeft = useRef(false)
  const touchStartCanScrollRight = useRef(false)
  const cashScrollRef = useRef<HTMLDivElement>(null)
  const donationScrollRef = useRef<HTMLDivElement>(null)

  const resetTouchState = useCallback(() => {
    touchStartX.current = null
    touchStartY.current = null
    isSwiping.current = false
    isVerticalScroll.current = false
  }, [])

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length !== 1 || document.querySelector('[role="dialog"]')) {
      resetTouchState()
      return
    }

    const target = e.target as HTMLElement | null
    const tag = target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      resetTouchState()
      return
    }

    touchStartX.current = e.touches[0].clientX
    touchStartY.current = e.touches[0].clientY
    isSwiping.current = false
    isVerticalScroll.current = false

    let el = target
    let canLeft = false
    let canRight = false

    while (el && el !== e.currentTarget) {
      const isScrollableX = el.scrollWidth > el.clientWidth + 1
      const style = window.getComputedStyle(el)
      const overflowX = style.overflowX
      const permitsScroll = overflowX === 'auto' || overflowX === 'scroll' || isScrollableX

      if (isScrollableX && permitsScroll) {
        if (el.scrollLeft > 0) {
          canLeft = true
        }
        if (el.scrollLeft + el.clientWidth < el.scrollWidth - 1) {
          canRight = true
        }
      }
      el = el.parentElement
    }

    touchStartCanScrollLeft.current = canLeft
    touchStartCanScrollRight.current = canRight
  }, [resetTouchState])

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null || isVerticalScroll.current) return
    if (e.touches.length !== 1) {
      resetTouchState()
      return
    }

    const absX = Math.abs(e.touches[0].clientX - touchStartX.current)
    const absY = Math.abs(e.touches[0].clientY - touchStartY.current)

    // Once the gesture is primarily vertical, lock out tab switching for this touch
    if (!isSwiping.current && absY > absX && absY > 10) {
      isVerticalScroll.current = true
      return
    }

    // Require clear horizontal dominance before entering swipe mode
    if (!isSwiping.current && absX > SWIPE_LOCK_DISTANCE && absX > absY * SWIPE_HORIZONTAL_RATIO) {
      isSwiping.current = true
    }
  }, [resetTouchState])

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    if (!isSwiping.current || isVerticalScroll.current || touchStartX.current === null || touchStartY.current === null) {
      resetTouchState()
      return
    }

    const deltaX = e.changedTouches[0].clientX - touchStartX.current
    const absY = Math.abs(e.changedTouches[0].clientY - touchStartY.current)
    resetTouchState()

    const threshold = Math.max(
      SWIPE_MIN_THRESHOLD,
      Math.min(SWIPE_MAX_THRESHOLD, window.innerWidth * SWIPE_VIEWPORT_RATIO)
    )
    if (Math.abs(deltaX) < threshold || Math.abs(deltaX) < absY * SWIPE_HORIZONTAL_RATIO) return

    // Check if touch target or any ancestor is horizontally scrollable in swipe direction
    let el = e.target as HTMLElement | null
    let canScrollInSwipeDirection = deltaX > 0 ? touchStartCanScrollLeft.current : touchStartCanScrollRight.current

    while (!canScrollInSwipeDirection && el && el !== e.currentTarget) {
      const isScrollableX = el.scrollWidth > el.clientWidth + 1
      const style = window.getComputedStyle(el)
      const overflowX = style.overflowX
      const permitsScroll = overflowX === 'auto' || overflowX === 'scroll' || isScrollableX

      if (isScrollableX && permitsScroll) {
        if (deltaX > 0 && el.scrollLeft > 0) {
          canScrollInSwipeDirection = true
          break
        }
        if (deltaX < 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) {
          canScrollInSwipeDirection = true
          break
        }
      }
      el = el.parentElement
    }

    if (canScrollInSwipeDirection) return

    if (deltaX > 0) {
      // Swipe right → go to previous tab (Cash Counter)
      setActiveTab(prev => prev === 'donation-tracker' ? 'cash-counter' : prev)
    } else {
      // Swipe left → go to next tab (Donation Tracker)
      setActiveTab(prev => prev === 'cash-counter' ? 'donation-tracker' : prev)
    }
  }, [resetTouchState])

  const getActiveScrollRef = useCallback(() => {
    return activeTab === 'cash-counter' ? cashScrollRef : donationScrollRef
  }, [activeTab])

  const scrollToTop = useCallback(() => {
    getActiveScrollRef().current?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [getActiveScrollRef])

  const scrollToBottom = useCallback(() => {
    const el = getActiveScrollRef().current
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    }
  }, [getActiveScrollRef])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (document.querySelector('[role="dialog"]')) return

      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      if (e.code === 'KeyC') {
        e.preventDefault()
        setActiveTab('cash-counter')
      } else if (e.code === 'KeyD') {
        e.preventDefault()
        setActiveTab('donation-tracker')
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return (
    <div
      className="flex flex-col h-dvh overflow-hidden bg-slate-50 dark:bg-slate-950 dark:text-slate-100"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={resetTouchState}
    >
      <Tabs activeTab={activeTab} onTabChange={setActiveTab} />
      
      {/* Tab Content Containers */}
      <div ref={cashScrollRef} id="panel-cash-counter" role="tabpanel" aria-labelledby="tab-cash-counter" className={`order-1 md:order-2 flex-1 overflow-y-auto w-full relative pt-[env(safe-area-inset-top)] md:pt-0 ${activeTab === 'cash-counter' ? 'block' : 'hidden'}`}>
        <CashCounterPage />
      </div>
      <div ref={donationScrollRef} id="panel-donation-tracker" role="tabpanel" aria-labelledby="tab-donation-tracker" className={`order-1 md:order-2 flex-1 overflow-y-auto w-full pt-[env(safe-area-inset-top)] md:pt-0 ${activeTab === 'donation-tracker' ? 'block' : 'hidden'}`}>
        <DonationTrackerPage />
      </div>
      
      {/* App Footer */}
      <div className="order-2 md:order-last flex items-center gap-2 px-2 py-1 md:pt-2 md:pb-[calc(0.5rem+env(safe-area-inset-bottom))] bg-slate-100/85 dark:bg-slate-900/85 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={scrollToTop}
          className="flex-1 min-h-[44px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800/70 hover:text-violet-600 dark:hover:text-violet-400 active:scale-[0.98] transition-all"
          aria-label="Scroll to top"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 15l7-7 7 7"/></svg>
        </button>
        <span className="text-xs font-medium text-slate-600 dark:text-slate-400 shrink-0 px-2 tabular-nums">
          v{__APP_VERSION__} • {__BUILD_DATE__}
        </span>
        <button
          type="button"
          onClick={scrollToBottom}
          className="flex-1 min-h-[44px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800/70 hover:text-violet-600 dark:hover:text-violet-400 active:scale-[0.98] transition-all"
          aria-label="Scroll to bottom"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7"/></svg>
        </button>
      </div>
    </div>
  )
}

export default App
