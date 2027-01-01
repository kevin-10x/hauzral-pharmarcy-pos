import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Search,
  Plus,
  X,
  Eye,
  Edit,
  Trash2,
  User,
  Phone,
  Mail,
  MapPin,
  Calendar,
  FileText,
  AlertTriangle,
  Shield,
  Star,
  ShoppingCart,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Download,
  Users,
  ArrowUpDown,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { get, post, put, del } from '../utils/api'
import { isMeaningfulAllergy, escapeCsvCell, formatKSh } from '../utils/clinical'
import type { Customer, Sale, Prescription } from '../types'

interface CustomerSummary {
  total_customers: number
  insured_count: number
  allergy_count: number
  total_loyalty_points: number
}

interface CustomersResponse {
  customers: Customer[]
  total: number
  page: number
  limit: number
  totalPages: number
  summary?: CustomerSummary
}

interface CustomerDetail extends Customer {
  recent_sales?: Sale[]
  prescriptions?: Array<Prescription & { item_count?: number }>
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

type FilterKey = 'all' | 'insured' | 'allergies' | 'loyalty'
type SortKey = 'name' | 'total_purchases' | 'loyalty_points' | 'created_at'

const backdrop: any = { hidden: { opacity: 0 }, visible: { opacity: 1 }, exit: { opacity: 0 } }
const modalAnim: any = {
  hidden: { opacity: 0, scale: 0.96, y: 16 },
  visible: { opacity: 1, scale: 1, y: 0, transition: { duration: 0.18, ease: 'easeOut' } },
  exit: { opacity: 0, scale: 0.96, y: 16, transition: { duration: 0.12 } },
}

export default function Customers() {
  const navigate = useNavigate()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [summary, setSummary] = useState<CustomerSummary>({
    total_customers: 0,
    insured_count: 0,
    allergy_count: 0,
    total_loyalty_points: 0,
  })
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [sortBy, setSortBy] = useState<SortKey>('name')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)
  const limit = 20

  const [showFormModal, setShowFormModal] = useState(false)
  const [showProfileModal, setShowProfileModal] = useState(false)
  const [profileTab, setProfileTab] = useState<'purchases' | 'prescriptions'>('purchases')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDetail | null>(null)
  const [formData, setFormData] = useState<CustomerFormData>(emptyForm)
  const [formError, setFormError] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim())
      setPage(1)
    }, 250)
    return () => clearTimeout(t)
  }, [search])

  const fetchCustomers = useCallback(async () => {
    try {
      setLoading(true)
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
        filter,
        sort_by: sortBy,
        sort_dir: sortDir,
      })
      if (debouncedSearch) params.set('search', debouncedSearch)
      const res = await get<CustomersResponse | Customer[]>(`/customers?${params.toString()}`)
      if (Array.isArray(res)) {
        setCustomers(res)
        setTotal(res.length)
        setTotalPages(1)
      } else {
        setCustomers(res.customers || [])
        setTotal(res.total || 0)
        setTotalPages(res.totalPages || 1)
        if (res.summary) setSummary(res.summary)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load customers')
    } finally {
      setLoading(false)
    }
  }, [page, filter, sortBy, sortDir, debouncedSearch])

  useEffect(() => {
    fetchCustomers()
  }, [fetchCustomers])

  const openAddModal = () => {
    setFormData(emptyForm)
    setFormError('')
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
    setFormError('')
    setEditingId(customer.id)
    setShowFormModal(true)
  }

  const openProfile = async (customer: Customer) => {
    setProfileTab('purchases')
    try {
      const res = await get<CustomerDetail>(`/customers/${customer.id}`)
      setSelectedCustomer({
        ...res,
        recent_sales: res.recent_sales || [],
        prescriptions: res.prescriptions || [],
      })
    } catch {
      setSelectedCustomer({ ...customer, recent_sales: [], prescriptions: [] })
    }
    setShowProfileModal(true)
  }

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')
    if (!formData.name.trim()) {
      setFormError('Customer name is required')
      return
    }
    if (!formData.phone.trim()) {
      setFormError('Phone number is required')
      return
    }
    try {
      setSubmitting(true)
      if (editingId) {
        await put(`/customers/${editingId}`, formData)
        toast.success('Customer updated successfully')
      } else {
        await post('/customers', formData)
        toast.success('Customer added successfully')
      }
      setShowFormModal(false)
      fetchCustomers()
    } catch (err) {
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
      toast.success('Customer deleted successfully')
      setShowDeleteConfirm(false)
      setShowProfileModal(false)
      setSelectedCustomer(null)
      fetchCustomers()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete customer')
    } finally {
      setDeleting(false)
    }
  }

  const handleExportCsv = async () => {
    setExporting(true)
    try {
      const params = new URLSearchParams({
        page: '1',
        limit: '200',
        filter,
        sort_by: sortBy,
        sort_dir: sortDir,
      })
      if (debouncedSearch) params.set('search', debouncedSearch)
      const res = await get<CustomersResponse | Customer[]>(`/customers?${params.toString()}`)
      const list = Array.isArray(res) ? res : res.customers || []
      const headers = ['ID', 'Name', 'Phone', 'Email', 'Insurance Provider', 'Insurance Number', 'Allergies', 'Loyalty Points', 'Total Purchases (KSh)', 'Prescriptions']
      const rows = list.map((c) => [
        c.id,
        c.name,
        c.phone,
        c.email || '',
        c.insurance_provider || '',
        c.insurance_number || '',
        isMeaningfulAllergy(c.allergies) ? c.allergies : '',
        c.loyalty_points || 0,
        c.total_purchases || 0,
        c.prescription_count || 0,
      ])
      const csv = [
        headers.map(escapeCsvCell).join(','),
        ...rows.map((r) => r.map(escapeCsvCell).join(',')),
      ].join('\n')
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `customers-${filter}-${new Date().toISOString().split('T')[0]}.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      toast.success(`Exported ${list.length} customer record(s)`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  const filterTabs: { key: FilterKey; label: string; count?: number }[] = [
    { key: 'all', label: 'All', count: summary.total_customers },
    { key: 'insured', label: 'Insured', count: summary.insured_count },
    { key: 'allergies', label: 'Allergies', count: summary.allergy_count },
    { key: 'loyalty', label: 'Loyalty' },
  ]

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Customers</h1>
          <p className="mt-0.5 text-sm text-slate-500">Patient profiles, allergies, insurance, and purchase history</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 shadow-xs transition hover:bg-slate-50 disabled:opacity-50"
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Export CSV
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            Add Customer
          </button>
        </div>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Total Patients</span>
            <Users className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{summary.total_customers.toLocaleString('en-KE')}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Insured Patients</span>
            <Shield className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{summary.insured_count.toLocaleString('en-KE')}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Allergy Alerts</span>
            <AlertTriangle className="h-4 w-4 text-red-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-red-600">{summary.allergy_count.toLocaleString('en-KE')}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Loyalty Points</span>
            <Star className="h-4 w-4 text-amber-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-amber-600">{summary.total_loyalty_points.toLocaleString('en-KE')}</p>
        </div>
      </div>

      {/* Filters, Search & Sort */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="flex gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setFilter(tab.key)
                setPage(1)
              }}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                filter === tab.key ? 'bg-white text-emerald-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
              {tab.count !== undefined && (
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${filter === tab.key ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center lg:max-w-lg">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search name, phone, email, insurance..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as SortKey)
                setPage(1)
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 outline-none focus:border-emerald-500"
            >
              <option value="name">Sort: Name</option>
              <option value="total_purchases">Sort: Purchases</option>
              <option value="loyalty_points">Sort: Loyalty</option>
              <option value="created_at">Sort: Date Added</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              title={`Direction: ${sortDir.toUpperCase()}`}
              className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50"
            >
              <ArrowUpDown className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-emerald-600" />
        </div>
      ) : customers.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white py-14 text-center text-slate-500">
          <User className="mx-auto mb-3 h-12 w-12 text-slate-300" />
          <p className="font-medium text-slate-700">No customers found</p>
          <p className="mt-1 text-xs">Try adjusting your search or filter, or add a new patient profile.</p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <th className="px-5 py-3">Patient</th>
                    <th className="px-5 py-3">Phone</th>
                    <th className="px-5 py-3">Insurance</th>
                    <th className="px-5 py-3 text-center">Loyalty</th>
                    <th className="px-5 py-3 text-center">Rx</th>
                    <th className="px-5 py-3 text-right">Purchases</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customers.map((customer) => {
                    const allergyFlag = customer.has_allergy_alert ?? isMeaningfulAllergy(customer.allergies)
                    return (
                      <tr key={customer.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900">{customer.name}</span>
                            {allergyFlag && (
                              <span
                                title={`Allergy: ${customer.allergies}`}
                                className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700"
                              >
                                <AlertTriangle className="h-3 w-3" />
                                Allergy
                              </span>
                            )}
                          </div>
                          {customer.email && <p className="text-xs text-slate-500">{customer.email}</p>}
                        </td>
                        <td className="px-5 py-3 text-slate-700">{customer.phone || '-'}</td>
                        <td className="px-5 py-3">
                          {customer.insurance_provider ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                              <Shield className="h-3 w-3" />
                              {customer.insurance_provider}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">Cash / Self-pay</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-center">
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-600">
                            <Star className="h-3.5 w-3.5" />
                            {customer.loyalty_points || 0}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-center text-xs font-medium text-slate-600">
                          {customer.prescription_count ?? 0}
                        </td>
                        <td className="px-5 py-3 text-right font-semibold text-slate-900">
                          {formatKSh(customer.total_purchases || 0, 0)}
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => navigate(`/pos?customer_id=${customer.id}`)}
                              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-emerald-50 hover:text-emerald-700"
                              title="Start POS Sale"
                            >
                              <ShoppingCart className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openProfile(customer)}
                              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-emerald-50 hover:text-emerald-700"
                              title="View Profile"
                            >
                              <Eye className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(customer)}
                              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-teal-50 hover:text-teal-700"
                              title="Edit"
                            >
                              <Edit className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedCustomer(customer)
                                setShowDeleteConfirm(true)
                              }}
                              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-red-50 hover:text-red-600"
                              title="Delete"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Cards */}
          <div className="space-y-3 md:hidden">
            {customers.map((customer) => {
              const allergyFlag = customer.has_allergy_alert ?? isMeaningfulAllergy(customer.allergies)
              return (
                <div key={customer.id} className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-slate-900">{customer.name}</h3>
                      <p className="text-xs text-slate-500">{customer.phone}</p>
                    </div>
                    {allergyFlag && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700">
                        <AlertTriangle className="h-3 w-3" /> Allergy
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>{customer.insurance_provider || 'Self-pay'}</span>
                    <span className="font-semibold text-emerald-700">{formatKSh(customer.total_purchases || 0, 0)}</span>
                  </div>
                  <div className="flex items-center gap-2 border-t border-slate-100 pt-2">
                    <button
                      type="button"
                      onClick={() => navigate(`/pos?customer_id=${customer.id}`)}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-50 py-1.5 text-xs font-semibold text-emerald-700"
                    >
                      <ShoppingCart className="h-3.5 w-3.5" /> POS
                    </button>
                    <button
                      type="button"
                      onClick={() => openProfile(customer)}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-100 py-1.5 text-xs font-semibold text-slate-700"
                    >
                      <Eye className="h-3.5 w-3.5" /> View
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(customer)}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-100 py-1.5 text-xs font-semibold text-slate-700"
                    >
                      <Edit className="h-3.5 w-3.5" /> Edit
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Pagination */}
          <div className="flex flex-col items-center justify-between gap-2 text-sm text-slate-500 sm:flex-row">
            <span>
              Showing {(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total} customer{total === 1 ? '' : 's'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" /> Prev
              </button>
              <span className="text-xs font-semibold text-slate-700">
                Page {page} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                Next <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </>
      )}

      {/* Add/Edit Modal */}
      <AnimatePresence>
        {showFormModal && (
          <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4" variants={backdrop} initial="hidden" animate="visible" exit="exit">
            <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => !submitting && setShowFormModal(false)} />
            <motion.div variants={modalAnim} initial="hidden" animate="visible" exit="exit" className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white shadow-2xl">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
                <h2 className="text-lg font-bold text-slate-900">{editingId ? 'Edit Customer' : 'Add Customer'}</h2>
                <button type="button" onClick={() => setShowFormModal(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <form onSubmit={handleFormSubmit} className="space-y-4 p-6">
                {formError && (
                  <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>{formError}</span>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name *</label>
                    <input
                      type="text"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Phone *</label>
                    <input
                      type="tel"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Email</label>
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Address</label>
                    <input
                      type="text"
                      value={formData.address}
                      onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Date of Birth</label>
                    <input
                      type="date"
                      value={formData.date_of_birth}
                      onChange={(e) => setFormData({ ...formData, date_of_birth: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Insurance Provider</label>
                    <input
                      type="text"
                      value={formData.insurance_provider}
                      onChange={(e) => setFormData({ ...formData, insurance_provider: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                      placeholder="e.g. SHA, Jubilee, AAR"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Insurance Member Number</label>
                    <input
                      type="text"
                      value={formData.insurance_number}
                      onChange={(e) => setFormData({ ...formData, insurance_number: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Drug Allergies</label>
                    <input
                      type="text"
                      value={formData.allergies}
                      onChange={(e) => setFormData({ ...formData, allergies: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                      placeholder="e.g. Penicillin, Sulfa (leave blank if none)"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Medical Notes</label>
                    <textarea
                      value={formData.medical_notes}
                      onChange={(e) => setFormData({ ...formData, medical_notes: e.target.value })}
                      rows={3}
                      className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    onClick={() => setShowFormModal(false)}
                    disabled={submitting}
                    className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    {editingId ? 'Save Changes' : 'Add Customer'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Enriched Profile Modal */}
      <AnimatePresence>
        {showProfileModal && selectedCustomer && (
          <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4" variants={backdrop} initial="hidden" animate="visible" exit="exit">
            <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => setShowProfileModal(false)} />
            <motion.div variants={modalAnim} initial="hidden" animate="visible" exit="exit" className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
                <h2 className="text-lg font-bold text-slate-900">Patient Profile</h2>
                <button type="button" onClick={() => setShowProfileModal(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="space-y-5 p-6">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-4">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-xl font-bold text-emerald-700">
                      {selectedCustomer.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <h3 className="text-xl font-bold text-slate-900">{selectedCustomer.name}</h3>
                      <p className="flex items-center gap-1.5 text-sm text-slate-500">
                        <Phone className="h-3.5 w-3.5" /> {selectedCustomer.phone}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => navigate(`/pos?customer_id=${selectedCustomer.id}`)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <ShoppingCart className="h-3.5 w-3.5" /> Start POS Sale
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/prescriptions?customer_id=${selectedCustomer.id}`)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      <FileText className="h-3.5 w-3.5" /> New Prescription
                    </button>
                  </div>
                </div>

                {isMeaningfulAllergy(selectedCustomer.allergies) && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wide text-red-800">Documented Allergy Alert</p>
                      <p className="mt-0.5 text-sm font-medium text-red-700">{selectedCustomer.allergies}</p>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="flex items-center gap-1 text-slate-500"><Mail className="h-3.5 w-3.5" /> Email</span>
                    <p className="mt-1 truncate font-medium text-slate-800">{selectedCustomer.email || '—'}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="flex items-center gap-1 text-slate-500"><MapPin className="h-3.5 w-3.5" /> Address</span>
                    <p className="mt-1 truncate font-medium text-slate-800">{selectedCustomer.address || '—'}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="flex items-center gap-1 text-slate-500"><Calendar className="h-3.5 w-3.5" /> DOB</span>
                    <p className="mt-1 font-medium text-slate-800">
                      {selectedCustomer.date_of_birth
                        ? new Date(selectedCustomer.date_of_birth).toLocaleDateString('en-KE')
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="flex items-center gap-1 text-slate-500"><Shield className="h-3.5 w-3.5" /> Insurance</span>
                    <p className="mt-1 truncate font-medium text-slate-800">
                      {selectedCustomer.insurance_provider
                        ? `${selectedCustomer.insurance_provider}${selectedCustomer.insurance_number ? ` (${selectedCustomer.insurance_number})` : ''}`
                        : 'Self-pay'}
                    </p>
                  </div>
                </div>

                {selectedCustomer.medical_notes && (
                  <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3.5">
                    <p className="text-xs font-bold text-teal-800">Medical Notes</p>
                    <p className="mt-1 text-sm text-teal-900">{selectedCustomer.medical_notes}</p>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-amber-50 p-3.5 text-center">
                    <p className="text-2xl font-bold text-amber-600">{selectedCustomer.loyalty_points || 0}</p>
                    <p className="text-xs font-medium text-amber-800">Loyalty Points</p>
                  </div>
                  <div className="rounded-xl bg-emerald-50 p-3.5 text-center">
                    <p className="text-xl font-bold text-emerald-700">{formatKSh(selectedCustomer.total_purchases || 0, 0)}</p>
                    <p className="text-xs font-medium text-emerald-800">Lifetime Spend</p>
                  </div>
                </div>

                {/* Tabs: Purchase History & Prescriptions */}
                <div>
                  <div className="mb-3 flex gap-1 rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setProfileTab('purchases')}
                      className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition ${
                        profileTab === 'purchases' ? 'bg-white text-emerald-800 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Purchase History ({selectedCustomer.recent_sales?.length || 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileTab('prescriptions')}
                      className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition ${
                        profileTab === 'prescriptions' ? 'bg-white text-emerald-800 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Prescriptions ({selectedCustomer.prescriptions?.length || 0})
                    </button>
                  </div>

                  {profileTab === 'purchases' ? (
                    selectedCustomer.recent_sales && selectedCustomer.recent_sales.length > 0 ? (
                      <div className="overflow-hidden rounded-xl border border-slate-200">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-slate-50 text-left text-slate-600">
                              <th className="px-3 py-2 font-semibold">Invoice</th>
                              <th className="px-3 py-2 font-semibold">Date</th>
                              <th className="px-3 py-2 font-semibold">Method</th>
                              <th className="px-3 py-2 text-right font-semibold">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {selectedCustomer.recent_sales.map((sale) => (
                              <tr key={sale.id}>
                                <td className="px-3 py-2 font-mono font-semibold text-slate-800">
                                  {sale.invoice_number || `#${sale.id}`}
                                </td>
                                <td className="px-3 py-2 text-slate-500">
                                  {new Date(sale.created_at).toLocaleDateString('en-KE')}
                                </td>
                                <td className="px-3 py-2 capitalize text-slate-600">{sale.payment_method}</td>
                                <td className="px-3 py-2 text-right font-semibold text-slate-900">
                                  {formatKSh(sale.total_amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="rounded-xl border border-slate-200 py-6 text-center text-xs text-slate-400">
                        No completed purchases recorded yet.
                      </p>
                    )
                  ) : selectedCustomer.prescriptions && selectedCustomer.prescriptions.length > 0 ? (
                    <div className="space-y-2">
                      {selectedCustomer.prescriptions.map((rx) => (
                        <div key={rx.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs">
                          <div>
                            <p className="font-semibold text-slate-900">
                              Rx #{rx.id} &bull; Dr. {rx.doctor_name}
                            </p>
                            <p className="text-slate-500">
                              {rx.prescription_date ? new Date(rx.prescription_date).toLocaleDateString('en-KE') : '—'}
                              {rx.diagnosis ? ` • ${rx.diagnosis}` : ''}
                              {rx.item_count !== undefined ? ` • ${rx.item_count} item(s)` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-semibold capitalize text-slate-700">
                              {rx.status}
                            </span>
                            <button
                              type="button"
                              onClick={() => navigate(`/pos?prescription_id=${rx.id}`)}
                              className="rounded-lg bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700 hover:bg-emerald-100"
                            >
                              Load POS
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-xl border border-slate-200 py-6 text-center text-xs text-slate-400">
                      No prescriptions linked to this patient yet.
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileModal(false)
                      openEditModal(selectedCustomer)
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                  >
                    <Edit className="h-4 w-4" /> Edit Profile
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileModal(false)
                      setShowDeleteConfirm(true)
                    }}
                    className="inline-flex items-center gap-2 rounded-lg bg-red-50 px-4 py-2 text-sm font-semibold text-red-600 hover:bg-red-100"
                  >
                    <Trash2 className="h-4 w-4" /> Delete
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
          <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4" variants={backdrop} initial="hidden" animate="visible" exit="exit">
            <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => !deleting && setShowDeleteConfirm(false)} />
            <motion.div variants={modalAnim} initial="hidden" animate="visible" exit="exit" className="relative w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-2xl">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-100">
                <Trash2 className="h-6 w-6 text-red-600" />
              </div>
              <h3 className="mb-2 text-lg font-bold text-slate-900">Delete Customer</h3>
              <p className="mb-6 text-sm text-slate-500">
                Are you sure you want to remove <strong>{selectedCustomer.name}</strong>? Their historical sales will remain intact.
              </p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={deleting}
                  className="flex-1 rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  Delete
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
