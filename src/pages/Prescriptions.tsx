import { useState, useEffect, useCallback, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Search,
  Plus,
  X,
  Eye,
  Edit,
  FileText,
  Loader2,
  Pill,
  User,
  Stethoscope,
  Trash2,
  CheckCircle,
  ShoppingCart,
  AlertTriangle,
  Printer,
  ChevronLeft,
  ChevronRight,
  Ban,
  Clock,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { get, post, put, del } from '../utils/api'
import type { Prescription, Customer, Medicine } from '../types'

interface PrescriptionStats {
  all: number
  active: number
  partial: number
  dispensed: number
  expired: number
  cancelled: number
}

interface PrescriptionItemForm {
  medicine_id: number | null
  medicine_search: string
  dosage: string
  frequency: string
  duration: string
  quantity_prescribed: number
  quantity_dispensed: number
  notes: string
}

interface PrescriptionFormData {
  customer_id: number | null
  selected_customer: Customer | null
  patient_name: string
  patient_phone: string
  doctor_name: string
  doctor_license: string
  hospital: string
  prescription_date: string
  diagnosis: string
  notes: string
  items: PrescriptionItemForm[]
}

const emptyItem = (): PrescriptionItemForm => ({
  medicine_id: null,
  medicine_search: '',
  dosage: '',
  frequency: '',
  duration: '',
  quantity_prescribed: 1,
  quantity_dispensed: 0,
  notes: '',
})

const createEmptyForm = (): PrescriptionFormData => ({
  customer_id: null,
  selected_customer: null,
  patient_name: '',
  patient_phone: '',
  doctor_name: '',
  doctor_license: '',
  hospital: '',
  prescription_date: new Date().toISOString().split('T')[0],
  diagnosis: '',
  notes: '',
  items: [emptyItem()],
})

const defaultStats: PrescriptionStats = {
  all: 0,
  active: 0,
  partial: 0,
  dispensed: 0,
  expired: 0,
  cancelled: 0,
}

type TabKey = 'all' | 'active' | 'partial' | 'dispensed' | 'expired' | 'cancelled'
type SortKey = 'recent' | 'date' | 'oldest'

const tabs: { key: TabKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'partial', label: 'Partial' },
  { key: 'dispensed', label: 'Dispensed' },
  { key: 'expired', label: 'Expired' },
  { key: 'cancelled', label: 'Cancelled' },
]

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

function getStatusText(status?: string | null): { label: string; className: string } {
  const s = (status || 'active').toLowerCase()
  if (s === 'active') return { label: 'Active', className: 'text-emerald-700 font-medium' }
  if (s === 'partial') return { label: 'Partially dispensed', className: 'text-amber-700 font-medium' }
  if (s === 'dispensed') return { label: 'Dispensed', className: 'text-blue-700 font-medium' }
  if (s === 'expired') return { label: 'Expired', className: 'text-slate-500 font-medium' }
  if (s === 'cancelled') return { label: 'Cancelled', className: 'text-red-700 font-medium' }
  return { label: status || 'Unknown', className: 'text-slate-600 font-medium' }
}

const backdrop = { hidden: { opacity: 0 }, visible: { opacity: 1 }, exit: { opacity: 0 } }
const modal = {
  hidden: { opacity: 0, scale: 0.97, y: 12 },
  visible: { opacity: 1, scale: 1, y: 0, transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] as const } },
  exit: { opacity: 0, scale: 0.97, y: 12, transition: { duration: 0.14 } },
}

export default function Prescriptions() {
  const [searchParams, setSearchParams] = useSearchParams()

  const [prescriptions, setPrescriptions] = useState<Prescription[]>([])
  const [stats, setStats] = useState<PrescriptionStats>(defaultStats)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useState<TabKey>('all')
  const [sort, setSort] = useState<SortKey>('recent')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)

  const [showFormModal, setShowFormModal] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [formData, setFormData] = useState<PrescriptionFormData>(createEmptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [showDetailModal, setShowDetailModal] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [selectedPrescription, setSelectedPrescription] = useState<Prescription | null>(null)
  const [dispenseDraft, setDispenseDraft] = useState<Record<number, number>>({})
  const [dispensing, setDispensing] = useState(false)
  const [updatingStatus, setUpdatingStatus] = useState(false)

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // Scoped autocomplete state (prevents cross-row dropdown bleed)
  const [customerSearch, setCustomerSearch] = useState('')
  const [customerResults, setCustomerResults] = useState<Customer[]>([])
  const [searchingCustomers, setSearchingCustomers] = useState(false)

  const [activeMedicineRow, setActiveMedicineRow] = useState<number | null>(null)
  const [medicineSearchResults, setMedicineSearchResults] = useState<Medicine[]>([])
  const [searchingMedicineRow, setSearchingMedicineRow] = useState<number | null>(null)

  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handledQueryRef = useRef(false)

  const resetFormHelpers = () => {
    setCustomerSearch('')
    setCustomerResults([])
    setActiveMedicineRow(null)
    setMedicineSearchResults([])
    setSearchingMedicineRow(null)
    setFormError(null)
  }

  const fetchPrescriptions = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const params = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
        sort,
      })
      if (activeTab !== 'all') params.set('status', activeTab)
      if (searchQuery.trim()) params.set('search', searchQuery.trim())

      const res = await get<any>(`/prescriptions?${params.toString()}`)
      const list: Prescription[] = Array.isArray(res) ? res : res?.prescriptions || []
      setPrescriptions(list)
      setTotal(Number(res?.total ?? list.length))
      setTotalPages(Math.max(1, Number(res?.totalPages ?? 1)))
      if (res?.stats) {
        setStats({
          all: Number(res.stats.all || 0),
          active: Number(res.stats.active || 0),
          partial: Number(res.stats.partial || 0),
          dispensed: Number(res.stats.dispensed || 0),
          expired: Number(res.stats.expired || 0),
          cancelled: Number(res.stats.cancelled || 0),
        })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load prescriptions'
      setError(msg)
      toast.error(msg)
      setPrescriptions([])
    } finally {
      setLoading(false)
    }
  }, [page, activeTab, sort, searchQuery])

  useEffect(() => {
    fetchPrescriptions()
  }, [fetchPrescriptions])

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    }
  }, [])

  // Support /prescriptions?new=1&customer_id=... deep links from Customers page
  useEffect(() => {
    if (handledQueryRef.current) return
    const wantNew = searchParams.get('new') === '1'
    const customerIdParam = searchParams.get('customer_id')
    if (!wantNew && !customerIdParam) return
    handledQueryRef.current = true

    const openPrelinked = async () => {
      resetFormHelpers()
      setEditingId(null)
      const next = createEmptyForm()
      if (customerIdParam) {
        try {
          const customer = await get<Customer>(`/customers/${customerIdParam}`)
          if (customer && customer.id) {
            next.customer_id = customer.id
            next.selected_customer = customer
            next.patient_name = customer.name || ''
            next.patient_phone = customer.phone || ''
          }
        } catch {
          // silently fall back to blank patient selector
        }
      }
      setFormData(next)
      setShowFormModal(true)
      setSearchParams({}, { replace: true })
    }

    openPrelinked()
  }, [searchParams, setSearchParams])

  const handleSearchChange = (value: string) => {
    setSearchInput(value)
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    searchDebounceRef.current = setTimeout(() => {
      setPage(1)
      setSearchQuery(value)
    }, 250)
  }

  const clearFilters = () => {
    setSearchInput('')
    setSearchQuery('')
    setActiveTab('all')
    setSort('recent')
    setPage(1)
  }

  const openNewModal = () => {
    resetFormHelpers()
    setEditingId(null)
    setFormData(createEmptyForm())
    setShowFormModal(true)
  }

  const openEditModal = (rx: Prescription) => {
    resetFormHelpers()
    setEditingId(rx.id)
    setFormData({
      customer_id: rx.customer_id ?? null,
      selected_customer: rx.customer_id
        ? {
            id: rx.customer_id,
            name: rx.customer_name || 'Linked Patient',
            phone: rx.customer_phone || '',
            email: '',
            address: '',
            date_of_birth: '',
            medical_notes: '',
            allergies: rx.customer_allergies || '',
            loyalty_points: 0,
            insurance_provider: rx.customer_insurance || '',
            insurance_number: rx.customer_insurance_number || '',
            total_purchases: 0,
          }
        : null,
      patient_name: rx.customer_name || '',
      patient_phone: rx.customer_phone || '',
      doctor_name: rx.doctor_name || '',
      doctor_license: rx.doctor_license || '',
      hospital: rx.hospital || '',
      prescription_date: rx.prescription_date ? rx.prescription_date.split('T')[0] : new Date().toISOString().split('T')[0],
      diagnosis: rx.diagnosis || '',
      notes: rx.notes || '',
      items:
        rx.items && rx.items.length > 0
          ? rx.items.map((it) => ({
              medicine_id: it.medicine_id,
              medicine_search: `${it.brand_name || `Medicine #${it.medicine_id}`}${it.generic_name ? ` (${it.generic_name})` : ''}${it.strength ? ` ${it.strength}` : ''}`,
              dosage: it.dosage || '',
              frequency: it.frequency || '',
              duration: it.duration || '',
              quantity_prescribed: Number(it.quantity_prescribed || 1),
              quantity_dispensed: Number(it.quantity_dispensed || 0),
              notes: it.notes || '',
            }))
          : [emptyItem()],
    })
    setShowDetailModal(false)
    setShowFormModal(true)
  }

  const searchCustomers = async (query: string) => {
    setCustomerSearch(query)
    if (query.trim().length < 2) {
      setCustomerResults([])
      return
    }
    try {
      setSearchingCustomers(true)
      const res = await get<any>(`/customers?search=${encodeURIComponent(query.trim())}&limit=8`)
      setCustomerResults(Array.isArray(res) ? res : res?.customers || [])
    } catch {
      setCustomerResults([])
    } finally {
      setSearchingCustomers(false)
    }
  }

  const selectCustomer = (customer: Customer) => {
    setFormData((prev) => ({
      ...prev,
      customer_id: customer.id,
      selected_customer: customer,
      patient_name: customer.name,
      patient_phone: customer.phone || '',
    }))
    setCustomerSearch('')
    setCustomerResults([])
  }

  const clearSelectedCustomer = () => {
    setFormData((prev) => ({
      ...prev,
      customer_id: null,
      selected_customer: null,
      patient_name: '',
      patient_phone: '',
    }))
    setCustomerSearch('')
    setCustomerResults([])
  }

  const searchMedicine = async (query: string, index: number) => {
    setFormData((prev) => {
      const items = [...prev.items]
      items[index] = {
        ...items[index],
        medicine_search: query,
        medicine_id: null,
      }
      return { ...prev, items }
    })
    setActiveMedicineRow(index)
    if (query.trim().length < 2) {
      setMedicineSearchResults([])
      return
    }
    try {
      setSearchingMedicineRow(index)
      const res = await get<any>(`/medicines?search=${encodeURIComponent(query.trim())}&limit=10`)
      setMedicineSearchResults(Array.isArray(res) ? res : res?.medicines || [])
    } catch {
      setMedicineSearchResults([])
    } finally {
      setSearchingMedicineRow(null)
    }
  }

  const selectMedicine = (medicine: Medicine, index: number) => {
    setFormData((prev) => {
      const items = [...prev.items]
      items[index] = {
        ...items[index],
        medicine_id: medicine.id,
        medicine_search: `${medicine.brand_name}${medicine.generic_name ? ` (${medicine.generic_name})` : ''}${medicine.strength ? ` - ${medicine.strength}` : ''}`,
      }
      return { ...prev, items }
    })
    setMedicineSearchResults([])
    setActiveMedicineRow(null)
  }

  const addItem = () => {
    setFormData((prev) => ({ ...prev, items: [...prev.items, emptyItem()] }))
  }

  const removeItem = (index: number) => {
    setFormData((prev) => {
      if (prev.items.length <= 1) return prev
      return { ...prev, items: prev.items.filter((_, i) => i !== index) }
    })
    if (activeMedicineRow === index) {
      setActiveMedicineRow(null)
      setMedicineSearchResults([])
    }
  }

  const updateItem = (index: number, field: keyof PrescriptionItemForm, value: string | number | null) => {
    setFormData((prev) => {
      const items = [...prev.items]
      items[index] = { ...items[index], [field]: value }
      return { ...prev, items }
    })
  }

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    if (!formData.doctor_name.trim()) {
      setFormError('Doctor name is required.')
      return
    }
    if (!formData.prescription_date) {
      setFormError('Prescription date is required.')
      return
    }
    const validItems = formData.items.filter((item) => item.medicine_id !== null)
    if (validItems.length === 0) {
      setFormError('Select at least one medicine from the search dropdown.')
      return
    }

    const payload = {
      customer_id: formData.customer_id,
      patient_name: formData.customer_id ? undefined : formData.patient_name.trim(),
      patient_phone: formData.customer_id ? undefined : formData.patient_phone.trim(),
      doctor_name: formData.doctor_name.trim(),
      doctor_license: formData.doctor_license.trim(),
      hospital: formData.hospital.trim(),
      prescription_date: formData.prescription_date,
      diagnosis: formData.diagnosis.trim(),
      notes: formData.notes.trim(),
      replace_items: editingId ? true : undefined,
      items: validItems.map((item) => ({
        medicine_id: item.medicine_id,
        dosage: item.dosage.trim(),
        frequency: item.frequency.trim(),
        duration: item.duration.trim(),
        quantity_prescribed: Math.max(1, Number(item.quantity_prescribed) || 1),
        quantity_dispensed: Math.max(0, Number(item.quantity_dispensed) || 0),
        notes: item.notes.trim(),
      })),
    }

    try {
      setSubmitting(true)
      if (editingId) {
        await put(`/prescriptions/${editingId}`, payload)
        toast.success('Prescription updated')
      } else {
        await post('/prescriptions', payload)
        toast.success('Prescription created')
      }
      setShowFormModal(false)
      setEditingId(null)
      setFormData(createEmptyForm())
      resetFormHelpers()
      fetchPrescriptions()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to save prescription'
      setFormError(message)
      toast.error(message)
    } finally {
      setSubmitting(false)
    }
  }

  const initDispenseDraft = (rx: Prescription) => {
    const draft: Record<number, number> = {}
    ;(rx.items || []).forEach((item) => {
      if (item.id) {
        draft[item.id] = Number(item.quantity_dispensed || 0)
      }
    })
    setDispenseDraft(draft)
  }

  const openDetail = async (prescription: Prescription) => {
    setSelectedPrescription(prescription)
    initDispenseDraft(prescription)
    setShowDetailModal(true)
    setDetailLoading(true)
    try {
      const res = await get<Prescription>(`/prescriptions/${prescription.id}`)
      setSelectedPrescription(res)
      initDispenseDraft(res)
    } catch {
      toast.error('Could not refresh prescription details')
    } finally {
      setDetailLoading(false)
    }
  }

  const handleDispenseFull = async (id: number) => {
    try {
      setDispensing(true)
      const updated = await put<Prescription>(`/prescriptions/${id}/dispense`)
      toast.success('Prescription marked as dispensed')
      setSelectedPrescription(updated)
      initDispenseDraft(updated)
      fetchPrescriptions()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to mark as dispensed')
    } finally {
      setDispensing(false)
    }
  }

  const handleDispensePartial = async () => {
    if (!selectedPrescription) return
    const items = (selectedPrescription.items || [])
      .filter((it) => it.id)
      .map((it) => ({
        id: it.id,
        quantity_dispensed: Math.min(
          Number(it.quantity_prescribed || 0),
          Math.max(0, Number(dispenseDraft[it.id] ?? it.quantity_dispensed ?? 0))
        ),
      }))
    try {
      setDispensing(true)
      const updated = await put<Prescription>(`/prescriptions/${selectedPrescription.id}/dispense`, { items })
      toast.success(updated.status === 'dispensed' ? 'Fully dispensed' : 'Dispensed quantities saved')
      setSelectedPrescription(updated)
      initDispenseDraft(updated)
      fetchPrescriptions()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save dispensing progress')
    } finally {
      setDispensing(false)
    }
  }

  const handleStatusChange = async (id: number, status: 'active' | 'expired' | 'cancelled') => {
    try {
      setUpdatingStatus(true)
      const updated = await put<Prescription>(`/prescriptions/${id}/status`, { status })
      toast.success(`Prescription marked as ${status}`)
      setSelectedPrescription(updated)
      fetchPrescriptions()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update status')
    } finally {
      setUpdatingStatus(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedPrescription) return
    try {
      setDeleting(true)
      await del(`/prescriptions/${selectedPrescription.id}`)
      toast.success('Prescription deleted')
      setShowDeleteConfirm(false)
      setShowDetailModal(false)
      setSelectedPrescription(null)
      fetchPrescriptions()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete prescription')
    } finally {
      setDeleting(false)
    }
  }

  const estimatedTotal = (rx: Prescription | null) => {
    if (!rx?.items) return 0
    return rx.items.reduce(
      (sum, it) => sum + Number(it.unit_price || 0) * Math.max(0, Number(it.quantity_prescribed || 0)),
      0
    )
  }

  const hasActiveFilters = activeTab !== 'all' || searchQuery.trim() !== '' || sort !== 'recent'
  const startIdx = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const endIdx = Math.min(total, page * PAGE_SIZE)

  return (
    <div className="space-y-6 p-4 sm:p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Prescriptions</h1>
          <p className="text-sm text-slate-500 mt-1">
            Track doctor prescriptions, patient allergies, stock readiness, and dispensing progress
          </p>
        </div>
        <button
          type="button"
          onClick={openNewModal}
          className="inline-flex items-center gap-2 bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          New Prescription
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 bg-white border border-slate-200 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        <div className="p-4">
          <p className="text-xs font-medium text-slate-500">Total</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{stats.all}</p>
        </div>
        <div className="p-4">
          <p className="text-xs font-medium text-slate-500">Active</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700 tabular-nums">{stats.active}</p>
        </div>
        <div className="p-4">
          <p className="text-xs font-medium text-slate-500">Partial</p>
          <p className="mt-1 text-2xl font-semibold text-amber-700 tabular-nums">{stats.partial}</p>
        </div>
        <div className="p-4">
          <p className="text-xs font-medium text-slate-500">Dispensed</p>
          <p className="mt-1 text-2xl font-semibold text-blue-700 tabular-nums">{stats.dispensed}</p>
        </div>
        <div className="p-4 col-span-2 sm:col-span-1">
          <p className="text-xs font-medium text-slate-500">Expired</p>
          <p className="mt-1 text-2xl font-semibold text-slate-600 tabular-nums">{stats.expired}</p>
        </div>
      </div>

      {/* Tabs, Search & Sort */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto shrink-0">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setActiveTab(tab.key)
                setPage(1)
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                activeTab === tab.key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
              <span className="ml-1.5 text-slate-400 tabular-nums">{stats[tab.key]}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-1 flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search patient, doctor, hospital, diagnosis, or Rx #..."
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
            aria-label="Sort prescriptions"
            className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none shrink-0"
          >
            <option value="recent">Sort: Recently Added</option>
            <option value="date">Sort: Prescription Date</option>
            <option value="oldest">Sort: Oldest First</option>
          </select>
        </div>
      </div>

      {/* Content */}
      {error && !loading ? (
        <div className="bg-white border border-red-200 rounded-xl p-8 text-center">
          <AlertTriangle className="w-8 h-8 text-red-500 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-900">Unable to load prescriptions</p>
          <p className="text-xs text-slate-500 mt-1">{error}</p>
          <button
            type="button"
            onClick={fetchPrescriptions}
            className="mt-4 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
          >
            Retry
          </button>
        </div>
      ) : loading ? (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden divide-y divide-slate-100">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="px-5 py-3.5 flex items-center justify-between gap-4 animate-pulse">
              <div className="space-y-2 flex-1">
                <div className="h-3.5 bg-slate-200 rounded w-36" />
                <div className="h-2.5 bg-slate-100 rounded w-52" />
              </div>
              <div className="h-3.5 bg-slate-100 rounded w-24 hidden sm:block" />
              <div className="h-6 bg-slate-100 rounded w-20" />
            </div>
          ))}
        </div>
      ) : prescriptions.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 text-center py-14 px-6">
          <FileText className="w-10 h-10 mx-auto mb-3 text-slate-300" />
          <p className="text-sm font-medium text-slate-900">
            {hasActiveFilters ? 'No matching prescriptions' : 'No prescriptions yet'}
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            {hasActiveFilters
              ? 'Try changing the status filter or searching with another name or Rx number.'
              : 'Record a prescription to track dosage instructions, check stock, and send items directly to POS.'}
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
              onClick={openNewModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
            >
              <Plus className="w-4 h-4" />
              New Prescription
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
                    <th className="px-5 py-3">Rx / Date</th>
                    <th className="px-5 py-3">Patient</th>
                    <th className="px-5 py-3">Prescriber</th>
                    <th className="px-5 py-3 text-right">Items</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {prescriptions.map((rx) => {
                    const st = getStatusText(rx.status)
                    const itemCount = rx.items?.length || 0
                    const est = estimatedTotal(rx)
                    const canDispense = ['active', 'partial'].includes((rx.status || '').toLowerCase())
                    return (
                      <tr
                        key={rx.id}
                        className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                        onClick={() => openDetail(rx)}
                      >
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900 tabular-nums">#{rx.id}</div>
                          <div className="text-xs text-slate-500 tabular-nums">{formatDate(rx.prescription_date)}</div>
                        </td>
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900">{rx.customer_name || 'Walk-in patient'}</div>
                          {hasAllergy(rx.customer_allergies) ? (
                            <div className="text-xs text-red-700 font-medium inline-flex items-center gap-1 mt-0.5">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              Allergy: {rx.customer_allergies}
                            </div>
                          ) : rx.customer_phone ? (
                            <div className="text-xs text-slate-500 tabular-nums">{rx.customer_phone}</div>
                          ) : null}
                        </td>
                        <td className="px-5 py-3">
                          <div className="text-slate-900">{rx.doctor_name}</div>
                          <div className="text-xs text-slate-500 truncate max-w-[200px]">
                            {[rx.hospital, rx.diagnosis].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-right">
                          <div className="text-slate-900 tabular-nums">
                            {itemCount} {itemCount === 1 ? 'item' : 'items'}
                          </div>
                          {est > 0 && (
                            <div className="text-xs text-slate-500 tabular-nums">{formatKSh(est)}</div>
                          )}
                        </td>
                        <td className="px-5 py-3">
                          <span className={`text-xs ${st.className}`}>{st.label}</span>
                        </td>
                        <td className="px-5 py-3" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1">
                            {canDispense && (
                              <Link
                                to={`/pos?rx=${rx.id}`}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors"
                                title="Send to POS"
                              >
                                <ShoppingCart className="w-4 h-4" />
                              </Link>
                            )}
                            <button
                              type="button"
                              onClick={() => openDetail(rx)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                              title="View Details"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {canDispense && (
                              <button
                                type="button"
                                onClick={() => handleDispenseFull(rx.id)}
                                disabled={dispensing}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition-colors disabled:opacity-50"
                                title="Mark Fully Dispensed"
                              >
                                <CheckCircle className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile List */}
          <div className="md:hidden divide-y divide-slate-200 bg-white rounded-xl border border-slate-200">
            {prescriptions.map((rx) => {
              const st = getStatusText(rx.status)
              const canDispense = ['active', 'partial'].includes((rx.status || '').toLowerCase())
              return (
                <div key={rx.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-slate-900 tabular-nums">
                        Rx #{rx.id} · {rx.customer_name || 'Walk-in'}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        Dr. {rx.doctor_name} · {formatDate(rx.prescription_date)} · {rx.items?.length || 0} items
                      </p>
                    </div>
                    <span className={`text-xs shrink-0 ${st.className}`}>{st.label}</span>
                  </div>
                  {hasAllergy(rx.customer_allergies) && (
                    <p className="text-xs text-red-700 font-medium flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Allergy: {rx.customer_allergies}
                    </p>
                  )}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openDetail(rx)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 py-2 rounded-lg transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" /> View
                    </button>
                    {canDispense && (
                      <Link
                        to={`/pos?rx=${rx.id}`}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 py-2 rounded-lg transition-colors"
                      >
                        <ShoppingCart className="w-3.5 h-3.5" /> Send to POS
                      </Link>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-500">
            <span className="tabular-nums">
              Showing {startIdx}–{endIdx} of {total} prescriptions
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

      {/* New / Edit Prescription Modal */}
      <AnimatePresence>
        {showFormModal && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={backdrop}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div
              className="absolute inset-0 bg-slate-900/40"
              onClick={() => {
                if (!submitting) {
                  setShowFormModal(false)
                  resetFormHelpers()
                }
              }}
            />
            <motion.div
              variants={modal}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-3xl max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-20">
                <h2 className="text-lg font-semibold text-slate-900">
                  {editingId ? `Edit Prescription #${editingId}` : 'New Prescription'}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowFormModal(false)
                    resetFormHelpers()
                  }}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleFormSubmit} className="p-6 space-y-6">
                {formError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{formError}</span>
                  </div>
                )}

                {/* Patient Section */}
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <User className="w-4 h-4 text-slate-400" />
                    Patient Information
                  </h3>

                  {formData.selected_customer ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-sm">
                        <div>
                          <span className="font-semibold text-slate-900">{formData.selected_customer.name}</span>
                          {formData.selected_customer.phone && (
                            <span className="text-slate-600 ml-2 tabular-nums">{formData.selected_customer.phone}</span>
                          )}
                          {formData.selected_customer.insurance_provider && (
                            <span className="text-slate-500 ml-2">· {formData.selected_customer.insurance_provider}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={clearSelectedCustomer}
                          className="text-xs font-medium text-emerald-800 hover:underline whitespace-nowrap shrink-0"
                        >
                          Change patient
                        </button>
                      </div>
                      {hasAllergy(formData.selected_customer.allergies) && (
                        <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>
                            <strong>Allergy alert:</strong> {formData.selected_customer.allergies}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="relative">
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Link Existing Customer (recommended)
                        </label>
                        <input
                          type="text"
                          value={customerSearch}
                          onChange={(e) => searchCustomers(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                          placeholder="Search by customer name or phone..."
                        />
                        {searchingCustomers && (
                          <Loader2 className="absolute right-3 top-8 w-4 h-4 animate-spin text-slate-400" />
                        )}
                        {customerResults.length > 0 && (
                          <div className="absolute z-30 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
                            {customerResults.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => selectCustomer(c)}
                                className="w-full text-left px-3 py-2 text-sm hover:bg-emerald-50 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="font-medium text-slate-900 truncate">{c.name}</div>
                                  <div className="text-xs text-slate-500 tabular-nums">
                                    {c.phone || 'No phone'}
                                    {hasAllergy(c.allergies) ? ` · Allergy: ${c.allergies}` : ''}
                                  </div>
                                </div>
                                <span className="text-xs font-medium text-emerald-700 shrink-0">Select</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Walk-in Name</label>
                          <input
                            type="text"
                            value={formData.patient_name}
                            onChange={(e) => setFormData((prev) => ({ ...prev, patient_name: e.target.value }))}
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                            placeholder="Optional"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Walk-in Phone</label>
                          <input
                            type="tel"
                            value={formData.patient_phone}
                            onChange={(e) => setFormData((prev) => ({ ...prev, patient_phone: e.target.value }))}
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none tabular-nums"
                            placeholder="Optional"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Doctor Section */}
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-slate-400" />
                    Prescriber Details
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Doctor Name *</label>
                      <input
                        type="text"
                        value={formData.doctor_name}
                        onChange={(e) => setFormData((prev) => ({ ...prev, doctor_name: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                        placeholder="e.g. Dr. Peter Kamau"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">License Number</label>
                      <input
                        type="text"
                        value={formData.doctor_license}
                        onChange={(e) => setFormData((prev) => ({ ...prev, doctor_license: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Hospital / Clinic</label>
                      <input
                        type="text"
                        value={formData.hospital}
                        onChange={(e) => setFormData((prev) => ({ ...prev, hospital: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Date, Diagnosis & Notes */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Prescription Date *</label>
                    <input
                      type="date"
                      value={formData.prescription_date}
                      onChange={(e) => setFormData((prev) => ({ ...prev, prescription_date: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Diagnosis</label>
                    <input
                      type="text"
                      value={formData.diagnosis}
                      onChange={(e) => setFormData((prev) => ({ ...prev, diagnosis: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      placeholder="Optional"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Pharmacist / Clinical Notes</label>
                    <textarea
                      value={formData.notes}
                      onChange={(e) => setFormData((prev) => ({ ...prev, notes: e.target.value }))}
                      rows={2}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none resize-none"
                      placeholder="Refill instructions, counseling reminders..."
                    />
                  </div>
                </div>

                {/* Medicines */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                      <Pill className="w-4 h-4 text-slate-400" />
                      Prescribed Medicines
                    </h3>
                    <button
                      type="button"
                      onClick={addItem}
                      className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Medicine
                    </button>
                  </div>

                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
                    {formData.items.map((item, index) => (
                      <div key={index} className="p-4 space-y-3 bg-white first:rounded-t-lg last:rounded-b-lg">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-slate-500">
                            Item {index + 1}
                            {item.medicine_id ? ' · Selected' : ' · Search and pick from inventory'}
                          </span>
                          {formData.items.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeItem(index)}
                              className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                              aria-label="Remove medicine"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="relative">
                          <input
                            type="text"
                            value={item.medicine_search}
                            onChange={(e) => searchMedicine(e.target.value, index)}
                            onFocus={() => setActiveMedicineRow(index)}
                            className={`w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none ${
                              item.medicine_id ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-300'
                            }`}
                            placeholder="Search medicine brand or generic name..."
                          />
                          {searchingMedicineRow === index && (
                            <Loader2 className="absolute right-3 top-2.5 w-4 h-4 animate-spin text-slate-400" />
                          )}
                          {activeMedicineRow === index &&
                            searchingMedicineRow === null &&
                            medicineSearchResults.length > 0 && (
                              <div className="absolute z-30 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
                                {medicineSearchResults.map((m) => (
                                  <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => selectMedicine(m, index)}
                                    className="w-full text-left px-3 py-2 text-sm hover:bg-emerald-50 flex items-center justify-between gap-2"
                                  >
                                    <div className="min-w-0">
                                      <span className="font-medium text-slate-900">{m.brand_name}</span>
                                      {m.generic_name && <span className="text-slate-500 ml-1">({m.generic_name})</span>}
                                      {m.strength && <span className="text-slate-400 ml-1">{m.strength}</span>}
                                    </div>
                                    <span className="text-xs text-slate-500 tabular-nums shrink-0">
                                      Stock: {m.total_stock ?? m.current_stock ?? 0}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">Dosage</label>
                            <input
                              type="text"
                              value={item.dosage}
                              onChange={(e) => updateItem(index, 'dosage', e.target.value)}
                              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                              placeholder="e.g. 500mg"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">Frequency</label>
                            <input
                              type="text"
                              value={item.frequency}
                              onChange={(e) => updateItem(index, 'frequency', e.target.value)}
                              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                              placeholder="e.g. 3x daily"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">Duration</label>
                            <input
                              type="text"
                              value={item.duration}
                              onChange={(e) => updateItem(index, 'duration', e.target.value)}
                              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                              placeholder="e.g. 7 days"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">Quantity</label>
                            <input
                              type="number"
                              min="1"
                              value={item.quantity_prescribed}
                              onChange={(e) => updateItem(index, 'quantity_prescribed', Math.max(1, parseInt(e.target.value) || 1))}
                              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none tabular-nums"
                            />
                          </div>
                        </div>
                        <input
                          type="text"
                          value={item.notes}
                          onChange={(e) => updateItem(index, 'notes', e.target.value)}
                          className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                          placeholder="Special instructions (e.g. take after meals)"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => {
                      setShowFormModal(false)
                      resetFormHelpers()
                    }}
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
                    {editingId ? 'Save Changes' : 'Create Prescription'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Detail & Dispensing Modal */}
      <AnimatePresence>
        {showDetailModal && selectedPrescription && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            variants={backdrop}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="absolute inset-0 bg-slate-900/40" onClick={() => setShowDetailModal(false)} />
            <motion.div
              variants={modal}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900 tabular-nums">
                    Prescription #{selectedPrescription.id}
                  </h2>
                  <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5 tabular-nums">
                    <span>{formatDate(selectedPrescription.prescription_date)}</span>
                    <span aria-hidden="true">·</span>
                    <span className={getStatusText(selectedPrescription.status).className}>
                      {getStatusText(selectedPrescription.status).label}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                    title="Print dispensing label"
                  >
                    <Printer className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(selectedPrescription)}
                    className="p-2 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50"
                    title="Edit prescription"
                  >
                    <Edit className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDetailModal(false)}
                    className="p-2 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                    aria-label="Close"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-5">
                {/* Allergy Alert */}
                {hasAllergy(selectedPrescription.customer_allergies) && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 flex items-start gap-2.5 text-sm">
                    <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                    <div>
                      <span className="font-semibold text-red-800">Allergy alert: </span>
                      <span className="text-red-700">{selectedPrescription.customer_allergies}</span>
                    </div>
                  </div>
                )}

                {/* Meta Info */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                  <div>
                    <p className="text-xs text-slate-500 mb-0.5">Patient</p>
                    <p className="font-medium text-slate-900">{selectedPrescription.customer_name || 'Walk-in'}</p>
                    {selectedPrescription.customer_phone && (
                      <p className="text-xs text-slate-500 tabular-nums">{selectedPrescription.customer_phone}</p>
                    )}
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 mb-0.5">Doctor</p>
                    <p className="font-medium text-slate-900">{selectedPrescription.doctor_name}</p>
                    {selectedPrescription.doctor_license && (
                      <p className="text-xs text-slate-500 font-mono">Lic: {selectedPrescription.doctor_license}</p>
                    )}
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 mb-0.5">Hospital / Clinic</p>
                    <p className="text-slate-800">{selectedPrescription.hospital || '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 mb-0.5">Estimated Total</p>
                    <p className="font-semibold text-slate-900 tabular-nums">
                      {estimatedTotal(selectedPrescription) > 0
                        ? formatKSh(estimatedTotal(selectedPrescription))
                        : '—'}
                    </p>
                  </div>
                </div>

                {selectedPrescription.diagnosis && (
                  <div className="text-sm">
                    <span className="text-xs font-medium text-slate-500">Diagnosis: </span>
                    <span className="text-slate-800">{selectedPrescription.diagnosis}</span>
                  </div>
                )}

                {selectedPrescription.notes && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
                    <p className="text-xs font-medium text-slate-500 mb-1">Notes</p>
                    <p className="text-slate-700 whitespace-pre-line">{selectedPrescription.notes}</p>
                  </div>
                )}

                {/* Medicines & Partial Dispense */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-slate-900">
                      Medicines ({selectedPrescription.items?.length || 0})
                    </h4>
                    {detailLoading && <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />}
                  </div>
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
                    {(selectedPrescription.items || []).map((item, idx) => {
                      const prescribed = Number(item.quantity_prescribed || 0)
                      const draftVal = item.id ? dispenseDraft[item.id] ?? Number(item.quantity_dispensed || 0) : 0
                      const stock = Number(item.total_stock ?? 0)
                      const shortStock = stock < Math.max(0, prescribed - draftVal)
                      const canEditDispense = ['active', 'partial'].includes((selectedPrescription.status || '').toLowerCase())
                      return (
                        <div key={item.id || idx} className="p-3.5 space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="font-medium text-slate-900 text-sm">
                                {item.brand_name || `Medicine #${item.medicine_id}`}
                                {item.strength ? <span className="text-slate-500 font-normal"> {item.strength}</span> : null}
                              </p>
                              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                                {[item.generic_name, item.dosage, item.frequency, item.duration].filter(Boolean).join(' · ') || 'No directions recorded'}
                              </p>
                            </div>
                            <div className="text-right shrink-0 text-xs tabular-nums">
                              <div className="font-medium text-slate-900">
                                {draftVal} / {prescribed} dispensed
                              </div>
                              <div className={shortStock ? 'text-amber-700 font-medium' : 'text-slate-500'}>
                                In stock: {stock}
                                {item.unit_price ? ` · ${formatKSh(item.unit_price)}` : ''}
                              </div>
                            </div>
                          </div>
                          {item.notes && <p className="text-xs text-slate-500 italic">{item.notes}</p>}
                          {canEditDispense && item.id && (
                            <div className="flex items-center gap-2 pt-1">
                              <label className="text-xs text-slate-600">Dispensed qty:</label>
                              <input
                                type="number"
                                min={0}
                                max={prescribed}
                                value={draftVal}
                                onChange={(e) => {
                                  const next = Math.min(prescribed, Math.max(0, parseInt(e.target.value) || 0))
                                  setDispenseDraft((prev) => ({ ...prev, [item.id]: next }))
                                }}
                                className="w-20 px-2 py-1 border border-slate-300 rounded text-xs tabular-nums focus:ring-2 focus:ring-emerald-500 outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setDispenseDraft((prev) => ({ ...prev, [item.id]: prescribed }))}
                                className="text-xs text-emerald-700 font-medium hover:underline"
                              >
                                Set full ({prescribed})
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-200">
                  {['active', 'partial'].includes((selectedPrescription.status || '').toLowerCase()) ? (
                    <>
                      <Link
                        to={`/pos?rx=${selectedPrescription.id}`}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
                      >
                        <ShoppingCart className="w-4 h-4" /> Send to POS
                      </Link>
                      <button
                        type="button"
                        onClick={handleDispensePartial}
                        disabled={dispensing}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-emerald-700 bg-emerald-50 rounded-lg hover:bg-emerald-100 transition-colors disabled:opacity-50"
                      >
                        {dispensing ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                        Save Dispensed Qty
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispenseFull(selectedPrescription.id)}
                        disabled={dispensing}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 transition-colors disabled:opacity-50"
                      >
                        <CheckCircle className="w-4 h-4" /> Mark Full Dispensed
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleStatusChange(selectedPrescription.id, 'active')}
                      disabled={updatingStatus}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg hover:bg-emerald-100 transition-colors disabled:opacity-50"
                    >
                      Reopen as Active
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                  <div className="flex items-center gap-3">
                    {['active', 'partial'].includes((selectedPrescription.status || '').toLowerCase()) && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleStatusChange(selectedPrescription.id, 'expired')}
                          disabled={updatingStatus}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                        >
                          <Clock className="w-3.5 h-3.5" /> Mark Expired
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStatusChange(selectedPrescription.id, 'cancelled')}
                          disabled={updatingStatus}
                          className="inline-flex items-center gap-1 text-amber-700 hover:text-amber-800"
                        >
                          <Ban className="w-3.5 h-3.5" /> Cancel Rx
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowDeleteConfirm(true)}
                      className="inline-flex items-center gap-1 text-red-600 hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowDetailModal(false)}
                    className="text-slate-600 hover:text-slate-900 font-medium"
                  >
                    Close
                  </button>
                </div>
              </div>

              {/* Hidden Printable Dispensing Sheet */}
              <div id="rx-print-sheet" className="hidden print:block">
                <div style={{ textAlign: 'center', fontWeight: 'bold', fontSize: '13px', marginBottom: '4px' }}>
                  HAUZRAL PHARMACY
                </div>
                <div style={{ textAlign: 'center', fontSize: '10px', marginBottom: '6px' }}>
                  PRESCRIPTION DISPENSING LABEL
                </div>
                <div style={{ borderTop: '1px dashed #000', paddingTop: '4px', marginBottom: '6px' }}>
                  <div>Rx #: {selectedPrescription.id}</div>
                  <div>Date: {formatDate(selectedPrescription.prescription_date)}</div>
                  <div>Patient: {selectedPrescription.customer_name || 'Walk-in'}</div>
                  <div>Doctor: Dr. {selectedPrescription.doctor_name}</div>
                  {selectedPrescription.hospital && <div>Facility: {selectedPrescription.hospital}</div>}
                  {hasAllergy(selectedPrescription.customer_allergies) && (
                    <div style={{ fontWeight: 'bold', marginTop: '3px' }}>
                      ALLERGY: {selectedPrescription.customer_allergies}
                    </div>
                  )}
                </div>
                <div style={{ borderTop: '1px dashed #000', paddingTop: '4px' }}>
                  {(selectedPrescription.items || []).map((it, i) => (
                    <div key={it.id || i} style={{ marginBottom: '6px' }}>
                      <div style={{ fontWeight: 'bold' }}>
                        {i + 1}. {it.brand_name || `Medicine #${it.medicine_id}`} {it.strength || ''}
                      </div>
                      <div>
                        Qty: {it.quantity_prescribed} (Disp: {dispenseDraft[it.id] ?? it.quantity_dispensed ?? 0})
                      </div>
                      <div>
                        {[it.dosage, it.frequency, it.duration].filter(Boolean).join(' | ')}
                      </div>
                      {it.notes && <div>Note: {it.notes}</div>}
                    </div>
                  ))}
                </div>
                {selectedPrescription.notes && (
                  <div style={{ borderTop: '1px dashed #000', paddingTop: '4px', marginTop: '4px' }}>
                    Notes: {selectedPrescription.notes}
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation */}
      <AnimatePresence>
        {showDeleteConfirm && selectedPrescription && (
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
              <h3 className="text-base font-semibold text-slate-900 mb-1.5">Delete Prescription</h3>
              <p className="text-sm text-slate-500 mb-5">
                Delete <strong className="text-slate-800">Rx #{selectedPrescription.id}</strong>? Prescriptions linked to completed sales cannot be deleted.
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
