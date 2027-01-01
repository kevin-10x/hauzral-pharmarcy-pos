import { useState, useEffect, useCallback, useRef } from 'react'
import { Link } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Search,
  Plus,
  X,
  Eye,
  Edit,
  Trash2,
  User,
  Mail,
  MapPin,
  Calendar,
  FileText,
  AlertTriangle,
  Shield,
  ShoppingCart,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Download,
  Phone,
  ClipboardList,
  ArrowUpRight,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { get, post, put, del } from '../utils/api'
import type { Customer, Sale } from '../types'

interface CustomerPrescriptionSummary {
  id: number
  doctor_name: string
  hospital?: string | null
  prescription_date: string
  diagnosis?: string | null
  status: string
  item_count: number
}

interface CustomerWithDetails extends Customer {
  total_orders?: number
  last_visit?: string | null
  recent_sales?: Sale[]
  prescriptions?: CustomerPrescriptionSummary[]
}

interface CustomerStats {
  total_customers: number
  insured_count: number
  allergy_count: number
  loyalty_members: number
  total_loyalty_points: number
  total_revenue: number
}

interface CustomerFormData {
  name: string
  phone: string
  email: string
  address: string
  date_of_birth: string
  medical_notes: string
  allergies: string
  insurance_provider: string
  insurance_number: string
}

type FilterKey = 'all' | 'insured' | 'allergies' | 'loyalty'
type SortKey = 'name' | 'purchases' | 'loyalty' | 'recent'
type ProfileTab = 'sales' | 'prescriptions'

const emptyForm: CustomerFormData = {
  name: '',
  phone: '',
  email: '',
  address: '',
  date_of_birth: '',
  medical_notes: '',
  allergies: '',
  insurance_provider: '',
  insurance_number: '',
}

const defaultStats: CustomerStats = {
  total_customers: 0,
  insured_count: 0,
  allergy_count: 0,
  loyalty_members: 0,
  total_loyalty_points: 0,
  total_revenue: 0,
}

const PAGE_SIZE = 20

function formatKSh(amount: number): string {
  const num = Number(amount) || 0
  return `KSh ${num.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`
}

function formatDate(value?: string | null): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })
}

function hasAllergy(value?: string | null): boolean {
  if (!value) return false
  const norm = value.trim().toLowerCase()
  return !['', 'none', 'none known', 'nil', 'n/a', 'na', 'no known allergies', 'nkda'].includes(norm)
}

function csvSafe(value: unknown): string {
  const str = String(value ?? '').replace(/"/g, '""')
  const needsPrefix = /^[=+\-@\t\r]/.test(str)
  return `"${needsPrefix ? `'${str}` : str}"`
}

const backdrop = { hidden: { opacity: 0 }, visible: { opacity: 1 }, exit: { opacity: 0 } }
const modal = {
  hidden: { opacity: 0, scale: 0.97, y: 12 },
  visible: { opacity: 1, scale: 1, y: 0, transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] as const } },
  exit: { opacity: 0, scale: 0.97, y: 12, transition: { duration: 0.14 } },
}

export default function Customers() {
  const [customers, setCustomers] = useState<Customer[]>([])
  const [stats, setStats] = useState<CustomerStats>(defaultStats)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [sort, setSort] = useState<SortKey>('name')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)

  const [showFormModal, setShowFormModal] = useState(false)
  const [showProfileModal, setShowProfileModal] = useState(false)
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileTab, setProfileTab] = useState<ProfileTab>('sales')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerWithDetails | null>(null)
  const [formData, setFormData] = useState<CustomerFormData>(emptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [exporting, setExporting] = useState(false)

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fetchCustomers = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const params = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
        filter,
        sort,
      })
      if (searchQuery.trim()) {
        params.set('search', searchQuery.trim())
      }
      const res = await get<any>(`/customers?${params.toString()}`)
      const list: Customer[] = Array.isArray(res) ? res : res?.customers || []
      setCustomers(list)
      setTotal(Number(res?.total ?? list.length))
      setTotalPages(Math.max(1, Number(res?.totalPages ?? 1)))
      if (res?.stats) {
        setStats({
          total_customers: Number(res.stats.total_customers || 0),
          insured_count: Number(res.stats.insured_count || 0),
          allergy_count: Number(res.stats.allergy_count || 0),
          loyalty_members: Number(res.stats.loyalty_members || 0),
          total_loyalty_points: Number(res.stats.total_loyalty_points || 0),
          total_revenue: Number(res.stats.total_revenue || 0),
        })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load customers'
      setError(msg)
      toast.error(msg)
      setCustomers([])
    } finally {
      setLoading(false)
    }
  }, [page, filter, sort, searchQuery])

  useEffect(() => {
    fetchCustomers()
  }, [fetchCustomers])

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [])

  const handleSearchChange = (value: string) => {
    setSearchInput(value)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      setPage(1)
      setSearchQuery(value)
    }, 250)
  }

  const clearFilters = () => {
    setSearchInput('')
    setSearchQuery('')
    setFilter('all')
    setSort('name')
    setPage(1)
  }

  const openAddModal = () => {
    setFormData(emptyForm)
    setFormError(null)
    setEditingId(null)
    setShowFormModal(true)
  }

  const openEditModal = (customer: Customer) => {
    setFormData({
      name: customer.name || '',
      phone: customer.phone || '',
      email: customer.email || '',
      address: customer.address || '',
      date_of_birth: customer.date_of_birth ? customer.date_of_birth.split('T')[0] : '',
      medical_notes: customer.medical_notes || '',
      allergies: customer.allergies || '',
      insurance_provider: customer.insurance_provider || '',
      insurance_number: customer.insurance_number || '',
    })
    setFormError(null)
    setEditingId(customer.id)
    setShowFormModal(true)
  }

  const openProfile = async (customer: Customer) => {
    setSelectedCustomer({ ...customer, recent_sales: [], prescriptions: [] })
    setProfileTab('sales')
    setShowProfileModal(true)
    setProfileLoading(true)
    try {
      const res = await get<CustomerWithDetails>(`/customers/${customer.id}`)
      setSelectedCustomer({
        ...res,
        recent_sales: Array.isArray(res.recent_sales) ? res.recent_sales : [],
        prescriptions: Array.isArray(res.prescriptions) ? res.prescriptions : [],
      })
    } catch {
      toast.error('Could not load full customer history')
    } finally {
      setProfileLoading(false)
    }
  }

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    const trimmedName = formData.name.trim()
    if (!trimmedName) {
      setFormError('Customer name is required.')
      return
    }
    const payload = {
      ...formData,
      name: trimmedName,
      phone: formData.phone.trim(),
      email: formData.email.trim(),
      address: formData.address.trim(),
      medical_notes: formData.medical_notes.trim(),
      allergies: formData.allergies.trim(),
      insurance_provider: formData.insurance_provider.trim(),
      insurance_number: formData.insurance_number.trim(),
    }
    try {
      setSubmitting(true)
      if (editingId) {
        const updated = await put<Customer>(`/customers/${editingId}`, payload)
        toast.success('Customer updated')
        if (selectedCustomer?.id === editingId) {
          setSelectedCustomer((prev) => (prev ? { ...prev, ...updated } : prev))
        }
      } else {
        await post('/customers', payload)
        toast.success('Customer added')
      }
      setShowFormModal(false)
      fetchCustomers()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Operation failed'
      setFormError(message)
      toast.error(message)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedCustomer) return
    try {
      setDeleting(true)
      await del(`/customers/${selectedCustomer.id}`)
      toast.success('Customer removed')
      setShowDeleteConfirm(false)
      setShowProfileModal(false)
      setSelectedCustomer(null)
      fetchCustomers()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove customer')
    } finally {
      setDeleting(false)
    }
  }

  const handleExportCsv = async () => {
    try {
      setExporting(true)
      const params = new URLSearchParams({ page: '1', limit: '200', filter, sort })
      if (searchQuery.trim()) params.set('search', searchQuery.trim())
      const res = await get<any>(`/customers?${params.toString()}`)
      const list: Customer[] = Array.isArray(res) ? res : res?.customers || []
      if (list.length === 0) {
        toast.error('No customers to export')
        return
      }
      const headers = [
        'Name', 'Phone', 'Email', 'Address', 'Date of Birth',
        'Insurance Provider', 'Insurance Number', 'Allergies',
        'Medical Notes', 'Loyalty Points', 'Total Purchases (KSh)',
      ]
      const rows = list.map((c) => [
        csvSafe(c.name),
        csvSafe(c.phone),
        csvSafe(c.email),
        csvSafe(c.address),
        csvSafe(c.date_of_birth),
        csvSafe(c.insurance_provider),
        csvSafe(c.insurance_number),
        csvSafe(c.allergies),
        csvSafe(c.medical_notes),
        csvSafe(c.loyalty_points ?? 0),
        csvSafe(c.total_purchases ?? 0),
      ].join(','))
      const csvContent = [headers.join(','), ...rows].join('\n')
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `customers-${new Date().toISOString().split('T')[0]}.csv`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast.success(`Exported ${list.length} customers`)
    } catch {
      toast.error('Failed to export customers')
    } finally {
      setExporting(false)
    }
  }

  const filterTabs: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: stats.total_customers },
    { key: 'insured', label: 'Insured', count: stats.insured_count },
    { key: 'allergies', label: 'Allergies', count: stats.allergy_count },
    { key: 'loyalty', label: 'Loyalty', count: stats.loyalty_members },
  ]

  const hasActiveFilters = filter !== 'all' || searchQuery.trim() !== '' || sort !== 'name'
  const startIdx = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const endIdx = Math.min(total, page * PAGE_SIZE)

  return (
    <div className="space-y-6 p-4 sm:p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Customers</h1>
          <p className="text-sm text-slate-500 mt-1">
            Patient directory, allergies, insurance records, and purchase history
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting || total === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Export CSV
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-2 bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add Customer
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-4 sm:px-5">
          <p className="text-xs font-medium text-slate-500">Total Customers</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{stats.total_customers.toLocaleString()}</p>
        </div>
        <div className="p-4 sm:px-5">
          <p className="text-xs font-medium text-slate-500">Insured Patients</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{stats.insured_count.toLocaleString()}</p>
        </div>
        <div className="p-4 sm:px-5">
          <p className="text-xs font-medium text-slate-500">Allergy Alerts</p>
          <p className={`mt-1 text-2xl font-semibold tabular-nums ${stats.allergy_count > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
            {stats.allergy_count.toLocaleString()}
          </p>
        </div>
        <div className="p-4 sm:px-5">
          <p className="text-xs font-medium text-slate-500">Total Loyalty Points</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700 tabular-nums">
            {stats.total_loyalty_points.toLocaleString()}
          </p>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto shrink-0">
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setFilter(tab.key)
                setPage(1)
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                filter === tab.key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
              <span className="ml-1.5 text-slate-400 tabular-nums">{tab.count}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-1 flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search name, phone, email, insurance, or allergy..."
              value={searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => handleSearchChange('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as SortKey)
              setPage(1)
            }}
            aria-label="Sort customers"
            className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none shrink-0"
          >
            <option value="name">Sort: Name (A–Z)</option>
            <option value="purchases">Sort: Highest Spend</option>
            <option value="loyalty">Sort: Most Loyalty Points</option>
            <option value="recent">Sort: Newest First</option>
          </select>
        </div>
      </div>

      {/* Content */}
      {error && !loading ? (
        <div className="bg-white border border-red-200 rounded-xl p-8 text-center">
          <AlertTriangle className="w-8 h-8 text-red-500 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-900">Unable to load customers</p>
          <p className="text-xs text-slate-500 mt-1">{error}</p>
          <button
            type="button"
            onClick={fetchCustomers}
            className="mt-4 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
          >
            Retry
          </button>
        </div>
      ) : loading ? (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="px-5 py-3.5 flex items-center justify-between gap-4 animate-pulse">
                <div className="space-y-2 flex-1">
                  <div className="h-3.5 bg-slate-200 rounded w-40" />
                  <div className="h-2.5 bg-slate-100 rounded w-56" />
                </div>
                <div className="h-3.5 bg-slate-100 rounded w-24 hidden sm:block" />
                <div className="h-3.5 bg-slate-100 rounded w-20 hidden md:block" />
                <div className="h-6 bg-slate-100 rounded w-20" />
              </div>
            ))}
          </div>
        </div>
      ) : customers.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 text-center py-14 px-6">
          <User className="w-10 h-10 mx-auto mb-3 text-slate-300" />
          <p className="text-sm font-medium text-slate-900">
            {hasActiveFilters ? 'No matching customers' : 'No customers recorded yet'}
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            {hasActiveFilters
              ? 'Try adjusting your search keywords or switching the active filter.'
              : 'Add patient profiles to track allergies, insurance details, loyalty points, and prescriptions.'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors"
              >
                Clear Filters
              </button>
            )}
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
            >
              <Plus className="w-4 h-4" />
              Add Customer
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-xs font-medium text-slate-500">
                    <th className="px-5 py-3">Customer</th>
                    <th className="px-5 py-3">Contact</th>
                    <th className="px-5 py-3">Insurance</th>
                    <th className="px-5 py-3 text-right">Loyalty</th>
                    <th className="px-5 py-3 text-right">Total Spend</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customers.map((customer) => (
                    <tr
                      key={customer.id}
                      className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                      onClick={() => openProfile(customer)}
                    >
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{customer.name}</div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                          {hasAllergy(customer.allergies) ? (
                            <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              Allergy: {customer.allergies}
                            </span>
                          ) : (
                            <span>No known allergies</span>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        <div className="text-slate-800 tabular-nums">{customer.phone || '—'}</div>
                        <div className="text-xs text-slate-500 truncate max-w-[200px]">
                          {customer.email || 'No email'}
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        {customer.insurance_provider ? (
                          <div>
                            <div className="text-slate-800">{customer.insurance_provider}</div>
                            {customer.insurance_number && (
                              <div className="text-xs text-slate-500 font-mono tabular-nums">
                                {customer.insurance_number}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 text-xs">Self-pay</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums text-slate-700">
                        {(customer.loyalty_points || 0).toLocaleString()} pts
                      </td>
                      <td className="px-5 py-3 text-right font-medium text-slate-900 tabular-nums">
                        {formatKSh(customer.total_purchases)}
                      </td>
                      <td className="px-5 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <Link
                            to={`/pos?customer=${customer.id}`}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors"
                            title="Start POS Sale"
                          >
                            <ShoppingCart className="w-4 h-4" />
                          </Link>
                          <button
                            type="button"
                            onClick={() => openProfile(customer)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                            title="View Profile"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(customer)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors"
                            title="Edit"
                          >
                            <Edit className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCustomer(customer)
                              setShowDeleteConfirm(true)
                            }}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors"
                            title="Delete"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile List */}
          <div className="md:hidden divide-y divide-slate-200 bg-white rounded-xl border border-slate-200">
            {customers.map((customer) => (
              <div key={customer.id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-slate-900">{customer.name}</h3>
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 mt-0.5 tabular-nums">
                      <span>{customer.phone || 'No phone'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{customer.insurance_provider || 'Self-pay'}</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-semibold text-slate-900 tabular-nums">
                      {formatKSh(customer.total_purchases)}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      {customer.loyalty_points || 0} pts
                    </div>
                  </div>
                </div>
                {hasAllergy(customer.allergies) && (
                  <p className="text-xs text-red-700 font-medium flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    Allergy: {customer.allergies}
                  </p>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => openProfile(customer)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 py-2 rounded-lg transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5" /> View Profile
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(customer)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 py-2 rounded-lg transition-colors"
                  >
                    <Edit className="w-3.5 h-3.5" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCustomer(customer)
                      setShowDeleteConfirm(true)
                    }}
                    className="px-3 inline-flex items-center justify-center text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 py-2 rounded-lg transition-colors"
                    aria-label="Delete customer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-500">
            <span className="tabular-nums">
              Showing {startIdx}–{endIdx} of {total} customers
            </span>
            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Previous
                </button>
                <span className="px-2 tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* Add/Edit Modal */}
      <AnimatePresence>
        {showFormModal && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={backdrop}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="absolute inset-0 bg-slate-900/40" onClick={() => !submitting && setShowFormModal(false)} />
            <motion.div
              variants={modal}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-lg max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
                <h2 className="text-lg font-semibold text-slate-900">
                  {editingId ? 'Edit Customer' : 'Add Customer'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <form onSubmit={handleFormSubmit} className="p-6 space-y-4">
                {formError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{formError}</span>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
                    <input
                      type="text"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      placeholder="e.g. Jane Wanjiku"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
                    <input
                      type="tel"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none tabular-nums"
                      placeholder="e.g. 0712 345 678"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      placeholder="jane@example.com"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                    <input
                      type="text"
                      value={formData.address}
                      onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Date of Birth</label>
                    <input
                      type="date"
                      value={formData.date_of_birth}
                      onChange={(e) => setFormData({ ...formData, date_of_birth: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Insurance Provider</label>
                    <input
                      type="text"
                      value={formData.insurance_provider}
                      onChange={(e) => setFormData({ ...formData, insurance_provider: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      placeholder="e.g. SHA, AAR, Jubilee"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Insurance / Member Number</label>
                    <input
                      type="text"
                      value={formData.insurance_number}
                      onChange={(e) => setFormData({ ...formData, insurance_number: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Known Drug Allergies</label>
                    <input
                      type="text"
                      value={formData.allergies}
                      onChange={(e) => setFormData({ ...formData, allergies: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      placeholder="e.g. Penicillin, Sulfa drugs, Aspirin"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Medical Notes</label>
                    <textarea
                      value={formData.medical_notes}
                      onChange={(e) => setFormData({ ...formData, medical_notes: e.target.value })}
                      rows={3}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none resize-none"
                      placeholder="Chronic conditions, dispensing preferences, caregiver info..."
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setShowFormModal(false)}
                    disabled={submitting}
                    className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    {editingId ? 'Save Changes' : 'Add Customer'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Profile Modal */}
      <AnimatePresence>
        {showProfileModal && selectedCustomer && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={backdrop}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="absolute inset-0 bg-slate-900/40" onClick={() => setShowProfileModal(false)} />
            <motion.div
              variants={modal}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">{selectedCustomer.name}</h2>
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 mt-0.5 tabular-nums">
                    <span>{selectedCustomer.phone || 'No phone'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{selectedCustomer.total_orders ?? selectedCustomer.recent_sales?.length ?? 0} completed orders</span>
                    {selectedCustomer.last_visit && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Last visit {formatDate(selectedCustomer.last_visit)}</span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowProfileModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-5">
                {/* Quick Actions */}
                <div className="flex flex-wrap gap-2">
                  <Link
                    to={`/pos?customer=${selectedCustomer.id}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
                  >
                    <ShoppingCart className="w-3.5 h-3.5" /> Start POS Sale
                  </Link>
                  <Link
                    to={`/prescriptions?new=1&customer_id=${selectedCustomer.id}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg hover:bg-emerald-100 transition-colors"
                  >
                    <ClipboardList className="w-3.5 h-3.5" /> New Prescription
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileModal(false)
                      openEditModal(selectedCustomer)
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors"
                  >
                    <Edit className="w-3.5 h-3.5" /> Edit Details
                  </button>
                </div>

                {/* Allergy Warning */}
                {hasAllergy(selectedCustomer.allergies) && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                    <div className="text-sm">
                      <span className="font-semibold text-red-800">Allergy alert: </span>
                      <span className="text-red-700">{selectedCustomer.allergies}</span>
                    </div>
                  </div>
                )}

                {/* Key Numbers */}
                <div className="grid grid-cols-3 border border-slate-200 rounded-lg divide-x divide-slate-200">
                  <div className="p-3.5">
                    <p className="text-xs text-slate-500">Total Spend</p>
                    <p className="text-base font-semibold text-slate-900 tabular-nums mt-0.5">
                      {formatKSh(selectedCustomer.total_purchases)}
                    </p>
                  </div>
                  <div className="p-3.5">
                    <p className="text-xs text-slate-500">Loyalty Points</p>
                    <p className="text-base font-semibold text-emerald-700 tabular-nums mt-0.5">
                      {(selectedCustomer.loyalty_points || 0).toLocaleString()} pts
                    </p>
                  </div>
                  <div className="p-3.5">
                    <p className="text-xs text-slate-500">Prescriptions</p>
                    <p className="text-base font-semibold text-slate-900 tabular-nums mt-0.5">
                      {selectedCustomer.prescriptions?.length ?? 0}
                    </p>
                  </div>
                </div>

                {/* Details Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm pt-1">
                  <div className="flex items-center gap-2 text-slate-700">
                    <Phone className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="tabular-nums">{selectedCustomer.phone || 'No phone recorded'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700">
                    <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="truncate">{selectedCustomer.email || 'No email recorded'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700">
                    <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>{selectedCustomer.address || 'No address recorded'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700">
                    <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="tabular-nums">
                      {selectedCustomer.date_of_birth ? formatDate(selectedCustomer.date_of_birth) : 'No DOB recorded'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700 sm:col-span-2">
                    <Shield className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>
                      {selectedCustomer.insurance_provider
                        ? `${selectedCustomer.insurance_provider}${selectedCustomer.insurance_number ? ` · Member #${selectedCustomer.insurance_number}` : ''}`
                        : 'Self-pay (no insurance on file)'}
                    </span>
                  </div>
                </div>

                {selectedCustomer.medical_notes && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600 mb-1">
                      <FileText className="w-3.5 h-3.5" /> Medical Notes
                    </div>
                    <p className="text-slate-700 whitespace-pre-line">{selectedCustomer.medical_notes}</p>
                  </div>
                )}

                {/* History Tabs */}
                <div className="space-y-3 pt-1">
                  <div className="flex items-center gap-4 border-b border-slate-200">
                    <button
                      type="button"
                      onClick={() => setProfileTab('sales')}
                      className={`pb-2.5 text-sm font-medium border-b-2 transition-colors ${
                        profileTab === 'sales'
                          ? 'border-emerald-600 text-emerald-700'
                          : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Purchase History ({selectedCustomer.recent_sales?.length || 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileTab('prescriptions')}
                      className={`pb-2.5 text-sm font-medium border-b-2 transition-colors ${
                        profileTab === 'prescriptions'
                          ? 'border-emerald-600 text-emerald-700'
                          : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Prescriptions ({selectedCustomer.prescriptions?.length || 0})
                    </button>
                  </div>

                  {profileLoading ? (
                    <div className="py-8 flex justify-center">
                      <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                    </div>
                  ) : profileTab === 'sales' ? (
                    selectedCustomer.recent_sales && selectedCustomer.recent_sales.length > 0 ? (
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-slate-50 text-left text-slate-500 border-b border-slate-200">
                              <th className="px-3.5 py-2 font-medium">Receipt</th>
                              <th className="px-3.5 py-2 font-medium">Date</th>
                              <th className="px-3.5 py-2 font-medium">Method</th>
                              <th className="px-3.5 py-2 font-medium">Status</th>
                              <th className="px-3.5 py-2 font-medium text-right">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {selectedCustomer.recent_sales.map((sale) => (
                              <tr key={sale.id}>
                                <td className="px-3.5 py-2 font-medium text-slate-900 tabular-nums">#{sale.id}</td>
                                <td className="px-3.5 py-2 text-slate-600 tabular-nums">{formatDate(sale.created_at)}</td>
                                <td className="px-3.5 py-2 text-slate-600 capitalize">{sale.payment_method || 'cash'}</td>
                                <td className="px-3.5 py-2 text-slate-600 capitalize">{sale.status || 'completed'}</td>
                                <td className="px-3.5 py-2 text-right font-medium text-slate-900 tabular-nums">
                                  {formatKSh(sale.total_amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="text-sm text-slate-500 py-6 text-center">No purchases recorded for this customer yet.</p>
                    )
                  ) : selectedCustomer.prescriptions && selectedCustomer.prescriptions.length > 0 ? (
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                      {selectedCustomer.prescriptions.map((rx) => (
                        <div key={rx.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                          <div>
                            <div className="font-medium text-slate-900">
                              Rx #{rx.id} · Dr. {rx.doctor_name}
                            </div>
                            <div className="text-slate-500 mt-0.5 tabular-nums">
                              {formatDate(rx.prescription_date)} · {rx.item_count} {rx.item_count === 1 ? 'medicine' : 'medicines'} ·{' '}
                              <span className="capitalize">{rx.status}</span>
                            </div>
                          </div>
                          <Link
                            to={`/pos?rx=${rx.id}`}
                            className="inline-flex items-center gap-1 text-emerald-700 font-medium hover:underline whitespace-nowrap shrink-0"
                          >
                            Dispense <ArrowUpRight className="w-3.5 h-3.5" />
                          </Link>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-slate-500 py-6 text-center">No prescriptions linked to this customer yet.</p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileModal(false)
                      setShowDeleteConfirm(true)
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove Customer
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowProfileModal(false)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors"
                  >
                    Close
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation */}
      <AnimatePresence>
        {showDeleteConfirm && selectedCustomer && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={backdrop}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="absolute inset-0 bg-slate-900/40" onClick={() => !deleting && setShowDeleteConfirm(false)} />
            <motion.div
              variants={modal}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-sm p-6 text-center"
            >
              <div className="w-11 h-11 rounded-full bg-red-50 flex items-center justify-center mx-auto mb-3">
                <Trash2 className="w-5 h-5 text-red-600" />
              </div>
              <h3 className="text-base font-semibold text-slate-900 mb-1.5">Remove Customer</h3>
              <p className="text-sm text-slate-500 mb-5">
                Deactivate <strong className="text-slate-800">{selectedCustomer.name}</strong> from the active directory? Past sales and prescriptions remain preserved.
              </p>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={deleting}
                  className="flex-1 px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                >
                  {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Remove
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
