import { useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Bot,
  CalendarClock,
  FileText,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Package,
  Pill,
  Settings,
  ShoppingCart,
  Truck,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { get } from '../utils/api'

interface NavigationItem {
  label: string
  path: string
  icon: LucideIcon
  roles?: string[]
}

const navItems: NavigationItem[] = [
  { label: 'Dashboard', path: '/', icon: LayoutDashboard },
  { label: 'POS Counter', path: '/pos', icon: ShoppingCart },
  { label: 'Inventory', path: '/inventory', icon: Package },
  { label: 'Customers', path: '/customers', icon: Users },
  { label: 'Prescriptions', path: '/prescriptions', icon: FileText },
  { label: 'Suppliers', path: '/suppliers', icon: Truck },
  { label: 'Reports', path: '/reports', icon: BarChart3 },
  { label: 'AI Assistant', path: '/ai-assistant', icon: Bot },
  { label: 'Employees', path: '/employees', icon: UserCog, roles: ['admin', 'manager', 'pharmacist'] },
  { label: 'Notifications', path: '/notifications', icon: Bell },
  { label: 'Settings', path: '/settings', icon: Settings, roles: ['admin', 'manager'] },
]

interface LowStockItem {
  id: number
  brand_name: string
  total_stock: number
  reorder_level?: number
}

interface ExpiringBatch {
  id: number
  brand_name: string
  batch_number: string
  expiry_date: string
  quantity: number
}

export default function POSNavigation() {
  const { user, logout, notifications, unreadCount, markNotificationRead, lockStation } = useAuth()
  const navigate = useNavigate()

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [lowStock, setLowStock] = useState<LowStockItem[]>([])
  const [expiring, setExpiring] = useState<ExpiringBatch[]>([])

  const alertsRef = useRef<HTMLDivElement>(null)
  const notifRef = useRef<HTMLDivElement>(null)

  const visibleNavItems = navItems.filter(item => !item.roles || (user && item.roles.includes(user.role)))

  useEffect(() => {
    let active = true
    Promise.all([
      get<LowStockItem[]>('/medicines/low-stock?threshold=10').catch(() => []),
      get<ExpiringBatch[]>('/medicines/expiry?days=60').catch(() => []),
    ]).then(([low, exp]) => {
      if (!active) return
      setLowStock(Array.isArray(low) ? low : [])
      setExpiring(Array.isArray(exp) ? exp : [])
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (alertsRef.current && !alertsRef.current.contains(e.target as Node)) setAlertsOpen(false)
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [])

  const alertCount = lowStock.length + expiring.length

  const handleLogout = () => {
    logout()
    navigate('/login', { replace: true })
  }

  return (
    <>
      <header className="relative z-40 shrink-0 border-b border-emerald-800/20 bg-emerald-900 text-white shadow-sm print:hidden">
        <div className="flex h-14 items-center justify-between gap-2 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-emerald-100 transition hover:bg-white/20"
            >
              <Menu size={19} />
            </button>
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-400 text-emerald-950">
                <Pill size={18} />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-bold leading-tight text-white">Hauzral Pharmacy</p>
                <p className="truncate text-[10px] font-medium uppercase tracking-wider text-emerald-300">POS Counter</p>
              </div>
            </div>
          </div>

          <div className="hidden items-center gap-1 lg:flex">
            {[
              { label: 'Dashboard', path: '/' },
              { label: 'Inventory', path: '/inventory' },
              { label: 'Customers', path: '/customers' },
              { label: 'Prescriptions', path: '/prescriptions' },
            ].map(item => (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.path === '/'}
                className={({ isActive }) =>
                  `rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    isActive ? 'bg-emerald-700 text-white' : 'text-emerald-100/85 hover:bg-white/10 hover:text-white'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <div ref={alertsRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setAlertsOpen(v => !v)
                  setNotifOpen(false)
                }}
                aria-label="Stock and expiry alerts"
                title="Stock & Expiry Alerts"
                className="relative flex h-9 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-xs font-semibold text-amber-200 transition hover:bg-white/20"
              >
                <AlertTriangle size={16} />
                <span className="hidden sm:inline">Alerts</span>
                {alertCount > 0 && (
                  <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-slate-950">
                    {alertCount > 99 ? '99+' : alertCount}
                  </span>
                )}
              </button>

              <AnimatePresence>
                {alertsOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.97 }}
                    transition={{ duration: 0.14 }}
                    className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                      <span className="text-sm font-semibold text-slate-900">Stock & Expiry Alerts</span>
                      <button type="button" onClick={() => setAlertsOpen(false)} className="rounded p-1 hover:bg-slate-100">
                        <X size={14} className="text-slate-400" />
                      </button>
                    </div>
                    <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
                      {alertCount === 0 ? (
                        <p className="py-8 text-center text-xs text-slate-400">All stock levels and expiry dates look healthy.</p>
                      ) : (
                        <>
                          {lowStock.slice(0, 6).map(item => (
                            <button
                              key={`low-${item.id}`}
                              type="button"
                              onClick={() => {
                                setAlertsOpen(false)
                                navigate('/inventory')
                              }}
                              className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-amber-50/60"
                            >
                              <div className="min-w-0 pr-2">
                                <p className="truncate text-xs font-semibold text-slate-800">{item.brand_name}</p>
                                <p className="text-[11px] text-amber-700">Low stock</p>
                              </div>
                              <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                {item.total_stock} left
                              </span>
                            </button>
                          ))}
                          {expiring.slice(0, 6).map(batch => (
                            <button
                              key={`exp-${batch.id}`}
                              type="button"
                              onClick={() => {
                                setAlertsOpen(false)
                                navigate('/inventory')
                              }}
                              className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-red-50/60"
                            >
                              <div className="min-w-0 pr-2">
                                <p className="truncate text-xs font-semibold text-slate-800">{batch.brand_name}</p>
                                <p className="flex items-center gap-1 text-[11px] text-red-700">
                                  <CalendarClock size={11} />
                                  Batch {batch.batch_number} &bull; {batch.quantity} units
                                </p>
                              </div>
                              <span className="shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-800">
                                {batch.expiry_date}
                              </span>
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAlertsOpen(false)
                        navigate('/inventory')
                      }}
                      className="w-full border-t border-slate-100 px-4 py-2.5 text-center text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                    >
                      Open Inventory
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div ref={notifRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(v => !v)
                  setAlertsOpen(false)
                }}
                aria-label="Notifications"
                title="Notifications"
                className="relative flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-emerald-100 transition hover:bg-white/20"
              >
                <Bell size={17} />
                {unreadCount > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>

              <AnimatePresence>
                {notifOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.97 }}
                    transition={{ duration: 0.14 }}
                    className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                      <span className="text-sm font-semibold text-slate-900">Notifications</span>
                      <button type="button" onClick={() => setNotifOpen(false)} className="rounded p-1 hover:bg-slate-100">
                        <X size={14} className="text-slate-400" />
                      </button>
                    </div>
                    <div className="max-h-72 overflow-y-auto">
                      {notifications.length === 0 ? (
                        <p className="py-8 text-center text-xs text-slate-400">No notifications</p>
                      ) : (
                        notifications.slice(0, 8).map(n => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => {
                              markNotificationRead(n.id)
                              setNotifOpen(false)
                              navigate('/notifications')
                            }}
                            className={`w-full border-b border-slate-50 px-4 py-2.5 text-left hover:bg-slate-50 ${
                              !n.is_read ? 'bg-emerald-50/60' : ''
                            }`}
                          >
                            <p className="truncate text-xs font-semibold text-slate-800">{n.title}</p>
                            <p className="mt-0.5 truncate text-[11px] text-slate-500">{n.message}</p>
                          </button>
                        ))
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setNotifOpen(false)
                        navigate('/notifications')
                      }}
                      className="w-full border-t border-slate-100 px-4 py-2.5 text-center text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                    >
                      View all notifications
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <button
              type="button"
              onClick={lockStation}
              title="Lock Station"
              aria-label="Lock station"
              className="flex h-9 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-xs font-semibold text-emerald-100 transition hover:bg-white/20"
            >
              <Lock size={15} />
              <span className="hidden md:inline">Lock</span>
            </button>

            <div className="hidden items-center gap-2 rounded-lg bg-emerald-950/50 px-2.5 py-1 sm:flex">
              <div className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500 text-[11px] font-bold text-white">
                {user?.full_name?.charAt(0).toUpperCase() || 'U'}
              </div>
              <div className="leading-tight">
                <p className="max-w-28 truncate text-[11px] font-semibold text-white">{user?.full_name}</p>
                <p className="text-[10px] capitalize text-emerald-300">{user?.role}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              aria-label="Sign out"
              title="Sign out"
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-emerald-100 transition hover:bg-red-500 hover:text-white"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs print:hidden"
            />
            <motion.aside
              initial={{ x: -288 }}
              animate={{ x: 0 }}
              exit={{ x: -288 }}
              transition={{ type: 'spring', damping: 28, stiffness: 280 }}
              className="fixed inset-y-0 left-0 z-[60] flex w-72 flex-col bg-emerald-950 text-white shadow-2xl print:hidden"
            >
              <div className="flex h-16 items-center justify-between border-b border-emerald-800/60 px-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-400 text-emerald-950">
                    <Pill size={19} />
                  </span>
                  <div>
                    <p className="text-sm font-bold text-white">Hauzral Pharmacy</p>
                    <p className="text-[10px] uppercase tracking-wider text-emerald-300">Healthcare ERP</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close navigation menu"
                  className="rounded-lg p-1.5 text-emerald-200 hover:bg-white/10 hover:text-white"
                >
                  <X size={18} />
                </button>
              </div>
              <nav className="flex-1 space-y-1 overflow-y-auto p-3">
                {visibleNavItems.map(item => {
                  const Icon = item.icon
                  return (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      end={item.path === '/'}
                      onClick={() => setDrawerOpen(false)}
                      className={({ isActive }) =>
                        `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                          isActive
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-emerald-100/80 hover:bg-white/10 hover:text-white'
                        }`
                      }
                    >
                      <Icon size={18} />
                      <span>{item.label}</span>
                    </NavLink>
                  )
                })}
              </nav>
              <div className="border-t border-emerald-800/60 p-3">
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false)
                    lockStation()
                  }}
                  className="mb-1.5 flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-emerald-100 hover:bg-white/10"
                >
                  <Lock size={17} />
                  <span>Lock Station</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-red-300 hover:bg-red-500/20 hover:text-red-200"
                >
                  <LogOut size={17} />
                  <span>Sign Out</span>
                </button>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  )
}
