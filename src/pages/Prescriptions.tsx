import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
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
  Clock,
  AlertTriangle,
  Printer,
  Ban,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { get, post, put, del } from '../utils/api'
import { useAuth } from '../context/AuthContext'
import { isMeaningfulAllergy, formatKSh } from '../utils/clinical'
import type { Prescription, Customer, Medicine } from '../types'

interface PrescriptionFormItem {
  id?: number
  medicine_id: number | null
  medicine_search: string
  dosage: string
  frequency: string
  duration: string
  quantity_prescribed: number
  quantity_dispensed?: number
  notes: string
}

interface PrescriptionFormData {
  customer_id: number | null
  patient_name: string
  patient_phone: string
  doctor_name: string
  doctor_license: string
  hospital: string
  prescription_date: string
  diagnosis: string
  notes: string
  status: string
  valid_until?: string
  source_reference?: string
  original_verified?: boolean
  items: PrescriptionFormItem[]
}

const emptyItem = (): PrescriptionFormItem => ({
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
  patient_name: '',
  patient_phone: '',
  doctor_name: '',
  doctor_license: '',
  hospital: '',
  prescription_date: new Date().toISOString().split('T')[0],
  diagnosis: '',
  notes: '',
  status: 'active',
  valid_until:'', source_reference:'', original_verified:false,
  items: [emptyItem()],
})

interface PrescriptionsResponse {
  prescriptions: Prescription[]
  total: number
  counts?: Record<string, number>
}

type TabKey = 'all' | 'active' | 'partial' | 'dispensed' | 'expired' | 'cancelled'

const tabs: { key: TabKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'partial', label: 'Partial' },
  { key: 'dispensed', label: 'Dispensed' },
  { key: 'expired', label: 'Expired' },
  { key: 'cancelled', label: 'Cancelled' },
]

const backdrop: any = { hidden: { opacity: 0 }, visible: { opacity: 1 }, exit: { opacity: 0 } }
const modalAnim: any = {
  hidden: { opacity: 0, scale: 0.96, y: 16 },
  visible: { opacity: 1, scale: 1, y: 0, transition: { duration: 0.18, ease: 'easeOut' } },
  exit: { opacity: 0, scale: 0.96, y: 16, transition: { duration: 0.12 } },
}

export default function Prescriptions() {
  const {user}=useAuth()
  const clinicalPendingKey='pharmacy-clinical-pending:'+(user?.id||'none')
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()

  const [prescriptions, setPrescriptions] = useState<Prescription[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({
    all: 0,
    active: 0,
    partial: 0,
    dispensed: 0,
    expired: 0,
    cancelled: 0,
  })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [activeTab, setActiveTab] = useState<TabKey>('all')

  // Form modal (create & edit)
  const [showFormModal, setShowFormModal] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [formData, setFormData] = useState<PrescriptionFormData>(createEmptyForm)
  const [submitting, setSubmitting] = useState(false)

  // Per-row medicine search state (fixes shared dropdown bug)
  const [medicineResultsByIndex, setMedicineResultsByIndex] = useState<Record<number, Medicine[]>>({})
  const [searchingMedicineIdx, setSearchingMedicineIdx] = useState<number | null>(null)

  // Customer autocomplete
  const [customerSearch, setCustomerSearch] = useState('')
  const [customerResults, setCustomerResults] = useState<Customer[]>([])
  const [searchingCustomers, setSearchingCustomers] = useState(false)
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false)

  // Detail modal + partial dispense state
  const [showDetailModal, setShowDetailModal] = useState(false)
  const [selectedPrescription, setSelectedPrescription] = useState<Prescription | null>(null)
  const [dispenseQtys, setDispenseQtys] = useState<Record<number, number>>({})
  const [dispensing, setDispensing] = useState(false)
  const [branches,setBranches]=useState<{id:number;name:string}[]>([])
  const [branchId,setBranchId]=useState<number>(0)
  const [clinicalEnabled,setClinicalEnabled]=useState(false)
  const [quote,setQuote]=useState<any>(null)
  const [paymentCash,setPaymentCash]=useState('')
  const [clinicalReview,setClinicalReview]=useState(false)
  const [cashReceived,setCashReceived]=useState(false)
  const [confirmedBatch,setConfirmedBatch]=useState(false)
  const [receipt,setReceipt]=useState<any>(null)
  const [closeReason,setCloseReason]=useState('')
  const createId=useRef(crypto.randomUUID())
  const pendingDispense=useRef<any>(null)
  const [pendingRef,setPendingRef]=useState<{id:number;ref:string}|null>(()=>{try{return JSON.parse(sessionStorage.getItem(clinicalPendingKey)||'null')}catch{return null}})
  useEffect(()=>{get<{enabled:boolean;branches:{id:number;name:string}[]}>('/prescriptions/capability').then(v=>{setClinicalEnabled(v.enabled);setBranches(v.branches);setBranchId(v.branches.length===1?v.branches[0].id:0)}).catch(()=>setClinicalEnabled(false))},[])
  const resetQuote=()=>{setQuote(null);setPaymentCash('');setClinicalReview(false);setCashReceived(false);setConfirmedBatch(false);setReceipt(null)}


  // Delete confirm modal
  const [deleteTarget, setDeleteTarget] = useState<Prescription | null>(null)
  const [deleting, setDeleting] = useState(false)

  // Dispensing label modal (safe React JSX printing)
  const [labelModalOpen, setLabelModalOpen] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])

  const fetchPrescriptions = useCallback(async () => {
    try {
      setLoading(true)
      setLoadError(null)
      const params = new URLSearchParams({ limit: '100' })
      if (activeTab !== 'all') params.set('status', activeTab)
      if (debouncedSearch) params.set('search', debouncedSearch)
      const res = await get<PrescriptionsResponse | Prescription[]>(`/prescriptions?${params.toString()}`)
      if (Array.isArray(res)) {
        setPrescriptions(res)
        setCounts((prev) => ({ ...prev, all: res.length }))
      } else {
        setPrescriptions(res.prescriptions || [])
        if (res.counts) setCounts(res.counts)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load prescriptions'
      setLoadError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }, [activeTab, debouncedSearch])

  useEffect(() => {
    fetchPrescriptions()
  }, [fetchPrescriptions])

  // Prefill new prescription modal when routed with ?customer_id=...
  useEffect(() => {
    const custId = searchParams.get('customer_id')
    if (!custId || !clinicalEnabled) return
    get<Customer>(`/customers/${encodeURIComponent(custId)}`)
      .then((c) => {
        setEditingId(null)
        createId.current=crypto.randomUUID()
        setFormData({
          ...createEmptyForm(),
          customer_id: c.id,
          patient_name: c.name,
          patient_phone: c.phone || '',
        })
        setCustomerSearch(c.name)
        setMedicineResultsByIndex({})
        setShowFormModal(true)
      })
      .catch(() => toast.error('Could not load selected patient'))
      .finally(() => {
        const next = new URLSearchParams(searchParams)
        next.delete('customer_id')
        setSearchParams(next, { replace: true })
      })
  }, [searchParams, setSearchParams,clinicalEnabled])

  const openCreateModal = () => {
    if(!clinicalEnabled)return;createId.current=crypto.randomUUID()
    setEditingId(null)
    setFormData(createEmptyForm())
    setCustomerSearch('')
    setCustomerResults([])
    setMedicineResultsByIndex({})
    setShowFormModal(true)
  }

  const openEditModal = (rx: Prescription) => {
    setEditingId(rx.id)
    setFormData({
      customer_id: rx.customer_id || null,
      patient_name: rx.customer_name || '',
      patient_phone: rx.customer_phone || '',
      doctor_name: rx.doctor_name || '',
      doctor_license: rx.doctor_license || '',
      hospital: rx.hospital || '',
      prescription_date: rx.prescription_date ? rx.prescription_date.split('T')[0] : new Date().toISOString().split('T')[0],
      diagnosis: rx.diagnosis || '',
      notes: rx.notes || '',
      status: (rx.status || 'active').toLowerCase(),
      items:
        rx.items && rx.items.length > 0
          ? rx.items.map((it) => ({
              id: it.id,
              medicine_id: it.medicine_id,
              medicine_search: `${it.brand_name}${it.generic_name ? ` (${it.generic_name})` : ''} ${it.strength || ''}`.trim(),
              dosage: it.dosage || '',
              frequency: it.frequency || '',
              duration: it.duration || '',
              quantity_prescribed: it.quantity_prescribed || 1,
              quantity_dispensed: it.quantity_dispensed || 0,
              notes: it.notes || '',
            }))
          : [emptyItem()],
    })
    setCustomerSearch(rx.customer_name || '')
    setCustomerResults([])
    setMedicineResultsByIndex({})
    setShowDetailModal(false)
    setShowFormModal(true)
  }

  const searchCustomers = async (query: string) => {
    setCustomerSearch(query)
    if (query.trim().length < 2) {
      setCustomerResults([])
      setShowCustomerDropdown(false)
      return
    }
    try {
      setSearchingCustomers(true)
      const res = await get<Customer[] | { customers?: Customer[] }>(
        `/customers?search=${encodeURIComponent(query)}&limit=10`
      )
      setCustomerResults(Array.isArray(res) ? res : res?.customers || [])
      setShowCustomerDropdown(true)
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
      patient_name: customer.name,
      patient_phone: customer.phone || '',
    }))
    setCustomerSearch(customer.name)
    setCustomerResults([])
    setShowCustomerDropdown(false)
  }

  const searchMedicine = async (query: string, index: number) => {
    setFormData((prev) => {
      const nextItems = [...prev.items]
      nextItems[index] = {
        ...nextItems[index],
        medicine_search: query,
        medicine_id: null,
      }
      return { ...prev, items: nextItems }
    })

    if (query.trim().length < 2) {
      setMedicineResultsByIndex((prev) => ({ ...prev, [index]: [] }))
      return
    }
    try {
      setSearchingMedicineIdx(index)
      const res = await get<Medicine[] | { medicines?: Medicine[] }>(
        `/medicines?search=${encodeURIComponent(query)}&limit=10`
      )
      const list = Array.isArray(res) ? res : res?.medicines || []
      setMedicineResultsByIndex((prev) => ({ ...prev, [index]: list }))
    } catch {
      setMedicineResultsByIndex((prev) => ({ ...prev, [index]: [] }))
    } finally {
      setSearchingMedicineIdx((curr) => (curr === index ? null : curr))
    }
  }

  const selectMedicine = (medicine: Medicine, index: number) => {
    setFormData((prev) => {
      const nextItems = [...prev.items]
      nextItems[index] = {
        ...nextItems[index],
        medicine_id: medicine.id,
        medicine_search: `${medicine.brand_name}${medicine.generic_name ? ` (${medicine.generic_name})` : ''} ${medicine.strength || ''}`.trim(),
      }
      return { ...prev, items: nextItems }
    })
    setMedicineResultsByIndex((prev) => ({ ...prev, [index]: [] }))
  }

  const addItem = () => {
    setFormData((prev) => ({ ...prev, items: [...prev.items, emptyItem()] }))
  }

  const removeItem = (index: number) => {
    setFormData((prev) => {
      if (prev.items.length <= 1) return prev
      return { ...prev, items: prev.items.filter((_, i) => i !== index) }
    })
    setMedicineResultsByIndex({})
  }

  const updateItem = (index: number, field: keyof PrescriptionFormItem, value: string | number | null) => {
    setFormData((prev) => {
      const nextItems = [...prev.items]
      nextItems[index] = { ...nextItems[index], [field]: value }
      return { ...prev, items: nextItems }
    })
  }

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if(!clinicalEnabled||editingId){toast.error('Only new, verified originals can be registered.');return}
    if(!formData.customer_id||!formData.original_verified||!formData.valid_until||!formData.source_reference||!formData.doctor_license){toast.error('Choose an existing patient and verify the original prescription, reference, license and validity.');return}

    if (!formData.doctor_name.trim()) {
      toast.error('Doctor name is required')
      return
    }
    if (!formData.prescription_date) {
      toast.error('Prescription date is required')
      return
    }
    const validItems = formData.items.filter((item) => item.medicine_id !== null)
    if (validItems.length === 0 || validItems.length!==formData.items.length) {
      toast.error('Select at least one medicine from the search dropdown')
      return
    }

    const payload = {
      client_request_id:createId.current, original_verified:formData.original_verified, valid_until:formData.valid_until, source_reference:formData.source_reference,
      customer_id: formData.customer_id,
      doctor_name: formData.doctor_name.trim(),
      doctor_license: formData.doctor_license.trim() || null,
      hospital: formData.hospital.trim() || null,
      prescription_date: formData.prescription_date,
      diagnosis: null,
      notes: formData.notes.trim() || null,
      status: formData.status,
      items: validItems.map((item) => ({
        id: item.id,
        medicine_id: item.medicine_id,
        dosage: item.dosage,
        frequency: item.frequency,
        duration: item.duration,
        quantity_prescribed: Math.max(1, Number(item.quantity_prescribed) || 1),
        quantity_dispensed: 0,
        notes: item.notes,
      })),
    }

    try {
      setSubmitting(true)
      if (editingId) {
        await put(`/prescriptions/${editingId}`, payload)
        toast.success('Prescription updated successfully')
      } else {
        await post('/prescriptions', payload)
        toast.success('Prescription created successfully')
      }
      setShowFormModal(false)
      setFormData(createEmptyForm())
      setEditingId(null)
      fetchPrescriptions()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save prescription')
    } finally {
      setSubmitting(false)
    }
  }

  const openDetail = async (prescription: Prescription) => {
    resetQuote();setCloseReason('');
    try {
      const res = await get<Prescription>(`/prescriptions/${prescription.id}`)
      setSelectedPrescription(res)
      const initQtys: Record<number, number> = {}
      for (const it of res.items || []) {
        initQtys[it.id] = it.quantity_dispensed || 0
      }
      setDispenseQtys(initQtys)
    } catch {
      setSelectedPrescription(prescription)
      const initQtys: Record<number, number> = {}
      for (const it of prescription.items || []) {
        initQtys[it.id] = it.quantity_dispensed || 0
      }
      setDispenseQtys(initQtys)
    }
    setShowDetailModal(true)
  }

  const savePartialDispense = async (rx: Prescription, markAllFull = false) => {
    if(!clinicalEnabled||!rx.clinical_verified||pendingRef||!branchId){toast.error('Verified prescription, branch and resolved previous receipt required.');return}
    try {
      resetQuote();setDispensing(true)
      const items=(rx.items||[]).map(it=>({id:it.id,expected_dispensed:it.quantity_dispensed||0,quantity:(markAllFull?it.quantity_prescribed:Number(dispenseQtys[it.id]??it.quantity_dispensed??0))-(it.quantity_dispensed||0)})).filter(it=>it.quantity>0)
      if(!items.length){toast.error('Choose a quantity to dispense.');return}
      const payload={branch_id:branchId,items}
      const q=await post<any>(`/prescriptions/${rx.id}/quote`,payload)
      setQuote({...q,payload})
    }catch(err){toast.error(err instanceof Error?err.message:'Cannot obtain verified quote')}
    finally{setDispensing(false)}
  }
  const applyReceipt=(result:any)=>{
    setSelectedPrescription(result.prescription);setReceipt(result.receipt);setQuote(null);pendingDispense.current=null;setPendingRef(null)
    sessionStorage.removeItem(clinicalPendingKey)
    const next:Record<number,number>={}
    for(const it of result.prescription.items||[])next[it.id]=it.quantity_dispensed||0
    setDispenseQtys(next);fetchPrescriptions()
    toast.success('Verified clinical dispense and cash receipt recorded.')
  }
  const recoverReceipt=async()=>{
    if(!pendingRef)return
    setDispensing(true)
    try{applyReceipt(await get<any>(`/prescriptions/${pendingRef.id}/receipt/${pendingRef.ref}`));setShowDetailModal(true)}
    catch(err){toast.error('No verified receipt yet. Do not repeat or release stock; reconcile with the pharmacist. Reference: '+pendingRef.ref)}
    finally{setDispensing(false)}
  }
  const commitDispense=async()=>{
    if(!quote||!selectedPrescription||!cashReceived||!clinicalReview||!confirmedBatch||pendingRef||!paymentCash||Number(paymentCash)<quote.total_amount)return
    const id=selectedPrescription.id,ref=crypto.randomUUID(),pending={id,ref}
    const payload={...quote.payload,client_request_id:ref,quote_token:quote.quote_token,expected_total:quote.total_amount,amount_paid:Number(paymentCash),payment_method:'cash',cash_received:true,clinically_reviewed:true,batch_verified:true}
    pendingDispense.current=payload
    try{sessionStorage.setItem(clinicalPendingKey,JSON.stringify(pending))}catch{toast.error('Cannot store recovery reference. No sale attempted.');return}
    setPendingRef(pending);setDispensing(true)
    try{applyReceipt(await post<any>(`/prescriptions/${id}/dispense`,payload))}
    catch(err){toast.error('Dispense not confirmed. Use Check existing receipt before releasing stock.')}
    finally{setDispensing(false)}
  }
  const retryExact=async()=>{
    if(!pendingRef||!pendingDispense.current)return
    setDispensing(true)
    try{applyReceipt(await post<any>(`/prescriptions/${pendingRef.id}/dispense`,pendingDispense.current))}
    catch{toast.error('Not confirmed. Keep the original reference for administrator reconciliation.')}
    finally{setDispensing(false)}
  }
  const updateStatus = async (rx: Prescription, newStatus: string) => {
    if(newStatus!=='cancelled'||!closeReason.trim()||pendingRef)return
    try{setDispensing(true);const updated=await post<Prescription>(`/prescriptions/${rx.id}/close`,{reason:closeReason.trim()});setSelectedPrescription(updated);resetQuote();setCloseReason('');fetchPrescriptions();toast.success('Remaining quantities cancelled; previously dispensed stock stays recorded.')}
    catch(err){toast.error(err instanceof Error?err.message:'Cancellation not confirmed')}
    finally{setDispensing(false)}
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    try {
      setDeleting(true)
      await del(`/prescriptions/${deleteTarget.id}`)
      toast.success(`Prescription #${deleteTarget.id} deleted`)
      setDeleteTarget(null)
      setShowDetailModal(false)
      setSelectedPrescription(null)
      fetchPrescriptions()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete prescription')
    } finally {
      setDeleting(false)
    }
  }

  const getStatusBadge = (status?: string | null) => {
    const lower = (status || 'active').toLowerCase()
    const styles: Record<string, string> = {
      active: 'bg-emerald-100 text-emerald-800',
      partial: 'bg-amber-100 text-amber-800',
      dispensed: 'bg-teal-100 text-teal-800',
      expired: 'bg-slate-200 text-slate-700',
      cancelled: 'bg-red-100 text-red-700',
    }
    return (
      <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${styles[lower] || styles.expired}`}>
        {lower === 'dispensed' ? <CheckCircle className="h-3 w-3" /> : lower === 'cancelled' ? <Ban className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
        {lower}
      </span>
    )
  }

  const estimatedTotal = (selectedPrescription?.items || []).reduce(
    (sum, it) => sum + (Number(it.unit_price) || 0) * Math.max(0, (it.quantity_prescribed || 0) - (it.quantity_dispensed || 0)),
    0
  )

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="print:hidden space-y-5">
        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Prescriptions</h1>
            <p className="mt-0.5 text-sm text-slate-500">Verified pharmacist dispensing, branch stock and physical cash receipts</p>
          </div>
          <button
            type="button"
            onClick={openCreateModal} disabled={!clinicalEnabled||!!pendingRef}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            New Prescription
          </button>
        </div>

        {!clinicalEnabled&&<p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Clinical writes require verified pharmacist enrollment. Existing records are read only.</p>}
        {pendingRef&&<div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">Unresolved dispense reference: {pendingRef.ref}. Do not release or repeat the stock. <button onClick={recoverReceipt} disabled={dispensing} className="ml-2 underline font-bold">Check existing receipt</button>{pendingDispense.current&&<button onClick={retryExact} disabled={dispensing} className="ml-2 underline font-bold">Retry exact reference</button>}</div>}
        {/* Status Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                activeTab === tab.key ? 'bg-white text-emerald-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${activeTab === tab.key ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                {counts[tab.key] ?? 0}
              </span>
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search by patient, doctor, hospital, or Rx #..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
          />
        </div>

        {loading ? (
          <div className="flex h-64 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-emerald-600" />
          </div>
        ) : loadError ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 py-12 text-center text-red-700">
            <p className="text-sm">{loadError}</p>
            <button
              type="button"
              onClick={fetchPrescriptions}
              className="mt-3 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
            >
              Try again
            </button>
          </div>
        ) : prescriptions.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white py-14 text-center text-slate-500">
            <FileText className="mx-auto mb-3 h-12 w-12 text-slate-300" />
            <p className="font-medium text-slate-700">No prescriptions found</p>
            <p className="mt-1 text-xs">Create a new prescription or switch status filters.</p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs md:block">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <th className="px-5 py-3">Rx #</th>
                      <th className="px-5 py-3">Date</th>
                      <th className="px-5 py-3">Patient</th>
                      <th className="px-5 py-3">Prescriber</th>
                      <th className="px-5 py-3 text-center">Items</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {prescriptions.map((rx) => {
                      const allergyFlag = rx.has_allergy_alert ?? isMeaningfulAllergy(rx.customer_allergies)
                      const canLoadPos = false
                      return (
                        <tr key={rx.id} className="hover:bg-slate-50/70">
                          <td className="px-5 py-3 font-mono font-semibold text-slate-900">#{rx.id}</td>
                          <td className="px-5 py-3 text-slate-600">
                            {rx.prescription_date ? new Date(rx.prescription_date).toLocaleDateString('en-KE') : '—'}
                          </td>
                          <td className="px-5 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-slate-900">{rx.customer_name || 'Walk-in Patient'}</span>
                              {allergyFlag && (
                                <span title='Allergy alert; open secure details' className="inline-flex items-center gap-0.5 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                                  <AlertTriangle className="h-2.5 w-2.5" /> Allergy
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-5 py-3">
                            <p className="font-medium text-slate-800">{rx.doctor_name}</p>
                            {rx.hospital && <p className="text-xs text-slate-500">{rx.hospital}</p>}
                          </td>
                          <td className="px-5 py-3 text-center">
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                              <Pill className="h-3 w-3" /> {rx.item_count ?? rx.items?.length ?? 0}
                            </span>
                          </td>
                          <td className="px-5 py-3">{getStatusBadge(rx.status)}</td>
                          <td className="px-5 py-3">
                            <div className="flex items-center justify-end gap-1">
                              {canLoadPos && (
                                <button
                                  type="button"
                                  onClick={() => navigate(`/pos?prescription_id=${rx.id}`)}
                                  className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50"
                                  title="Load into POS"
                                >
                                  <ShoppingCart className="h-4 w-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openDetail(rx)}
                                className="rounded-lg p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"
                                title="View & Dispense"
                              >
                                <Eye className="h-4 w-4" />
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
              {prescriptions.map((rx) => (
                <div key={rx.id} className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 className="font-semibold text-slate-900">Rx #{rx.id} &bull; {rx.customer_name || 'Walk-in'}</h3>
                      <p className="text-xs text-slate-500">
                        Dr. {rx.doctor_name} &bull; {rx.prescription_date ? new Date(rx.prescription_date).toLocaleDateString('en-KE') : '—'}
                      </p>
                    </div>
                    {getStatusBadge(rx.status)}
                  </div>
                  <div className="flex items-center gap-2 border-t border-slate-100 pt-2">
                    <button
                      type="button"
                      onClick={() => openDetail(rx)}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-100 py-1.5 text-xs font-semibold text-slate-700"
                    >
                      <Eye className="h-3.5 w-3.5" /> View
                    </button>
                    {false && (
                      <button
                        type="button"
                        onClick={() => navigate(`/pos?prescription_id=${rx.id}`)}
                        className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 py-1.5 text-xs font-semibold text-white"
                      >
                        <ShoppingCart className="h-3.5 w-3.5" /> POS
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Create / Edit Modal */}
      <AnimatePresence>
        {showFormModal && (
          <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4 print:hidden" variants={backdrop} initial="hidden" animate="visible" exit="exit">
            <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => !submitting && setShowFormModal(false)} />
            <motion.div variants={modalAnim} initial="hidden" animate="visible" exit="exit" className="relative max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
                <h2 className="text-lg font-bold text-slate-900">
                  {editingId ? `Edit Prescription #${editingId}` : 'New Prescription'}
                </h2>
                <button type="button" onClick={() => setShowFormModal(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <form onSubmit={handleFormSubmit} className="space-y-6 p-6">
                {/* Patient */}
                <div>
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <User className="h-4 w-4 text-emerald-600" /> Patient Information
                  </h3>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="relative sm:col-span-2">
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Linked Patient (search existing)</label>
                      <input
                        type="text"
                        value={customerSearch}
                        onChange={(e) => {
                          setFormData((prev) => ({ ...prev, customer_id: null, patient_name: e.target.value }))
                          searchCustomers(e.target.value)
                        }}
                        onFocus={() => customerResults.length > 0 && setShowCustomerDropdown(true)}
                        onBlur={() => setTimeout(() => setShowCustomerDropdown(false), 180)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                        placeholder="Search by customer name or phone..."
                      />
                      {searchingCustomers && <Loader2 className="absolute right-3 top-8 h-4 w-4 animate-spin text-slate-400" />}
                      {formData.customer_id && (
                        <span className="mt-1 inline-block text-[11px] font-medium text-emerald-700">
                          Linked to Patient #{formData.customer_id}
                        </span>
                      )}
                      {showCustomerDropdown && customerResults.length > 0 && (
                        <div className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                          {customerResults.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => selectCustomer(c)}
                              className="flex w-full items-center justify-between border-b border-slate-50 px-3 py-2 text-left text-xs hover:bg-emerald-50"
                            >
                              <div>
                                <span className="font-semibold text-slate-900">{c.name}</span>
                                <span className="ml-2 text-slate-500">{c.phone}</span>
                              </div>
                              {(c.has_allergy_alert ?? isMeaningfulAllergy(c.allergies)) && (
                                <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">Allergy</span>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Status</label>
                      <select
                        disabled value={formData.status}
                        onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm capitalize outline-none focus:border-emerald-500"
                      >
                        {['active'].map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Doctor */}
                <div>
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Stethoscope className="h-4 w-4 text-emerald-600" /> Prescriber Details
                  </h3>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Doctor Name *</label>
                      <input
                        type="text"
                        value={formData.doctor_name}
                        onChange={(e) => setFormData({ ...formData, doctor_name: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                        required
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Prescriber License Number *</label>
                      <input
                        type="text"
                        required value={formData.doctor_license}
                        onChange={(e) => setFormData({ ...formData, doctor_license: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Hospital / Clinic</label>
                      <input
                        type="text"
                        value={formData.hospital}
                        onChange={(e) => setFormData({ ...formData, hospital: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>
                </div>

                {/* Date & Diagnosis */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Prescription Date *</label>
                    <input
                      type="date"
                      value={formData.prescription_date}
                      onChange={(e) => setFormData({ ...formData, prescription_date: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                      required
                    />
                  </div>
                  <div><label className="mb-1 block text-xs font-semibold text-slate-700">Verified valid through *</label><input required type="date" value={formData.valid_until||''} onChange={e=>setFormData({...formData,valid_until:e.target.value})} className="w-full rounded-lg border px-3 py-2 text-sm"/></div>
                  <div className="sm:col-span-2"><label className="mb-1 block text-xs font-semibold text-slate-700">Original prescriber reference *</label><input required maxLength={100} value={formData.source_reference||''} onChange={e=>setFormData({...formData,source_reference:e.target.value})} className="w-full rounded-lg border px-3 py-2 text-sm"/></div>
                  <label className="sm:col-span-2 flex items-center gap-2 text-xs"><input type="checkbox" required checked={!!formData.original_verified} onChange={e=>setFormData({...formData,original_verified:e.target.checked})}/> I verified the original signed prescription, patient identity, prescriber registration, dates and directions. This is not a new prescription issued by the software.</label>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Clinical Notes</label>
                    <textarea
                      value={formData.notes}
                      onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                      rows={2}
                      className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                {/* Medicines (per-row search dropdown) */}
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <Pill className="h-4 w-4 text-emerald-600" /> Prescribed Medicines
                    </h3>
                    <button
                      type="button"
                      onClick={addItem}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Medicine
                    </button>
                  </div>
                  <div className="space-y-3">
                    {formData.items.map((item, index) => {
                      const rowResults = medicineResultsByIndex[index] || []
                      return (
                        <div key={index} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-slate-600">Medicine #{index + 1}</span>
                            {formData.items.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeItem(index)}
                                className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          <div className="relative">
                            <input
                              type="text"
                              value={item.medicine_search}
                              onChange={(e) => searchMedicine(e.target.value, index)}
                              className={`w-full rounded-lg border bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 ${
                                item.medicine_id ? 'border-emerald-400' : 'border-slate-300'
                              }`}
                              placeholder="Search medicine by brand or generic name..."
                            />
                            {searchingMedicineIdx === index && (
                              <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-slate-400" />
                            )}
                            {rowResults.length > 0 && searchingMedicineIdx !== index && (
                              <div className="absolute z-20 mt-1 max-h-44 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                                {rowResults.map((m) => (
                                  <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => selectMedicine(m, index)}
                                    className="flex w-full items-center justify-between border-b border-slate-50 px-3 py-2 text-left text-xs hover:bg-emerald-50"
                                  >
                                    <div>
                                      <span className="font-semibold text-slate-900">{m.brand_name}</span>
                                      <span className="ml-1 text-slate-500">({m.generic_name}) {m.strength}</span>
                                    </div>
                                    <span className="text-[11px] font-medium text-emerald-700">
                                      Stock: {m.total_stock ?? 0}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-slate-600">Dosage</label>
                              <input
                                type="text"
                                value={item.dosage}
                                onChange={(e) => updateItem(index, 'dosage', e.target.value)}
                                placeholder="As prescribed" required
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-slate-600">Frequency</label>
                              <input
                                type="text"
                                value={item.frequency}
                                onChange={(e) => updateItem(index, 'frequency', e.target.value)}
                                placeholder="As prescribed" required
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-slate-600">Duration</label>
                              <input
                                type="text"
                                value={item.duration}
                                onChange={(e) => updateItem(index, 'duration', e.target.value)}
                                placeholder="As prescribed" required
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-slate-600">Qty Prescribed</label>
                              <input
                                type="number"
                                min="1"
                                value={item.quantity_prescribed}
                                onChange={(e) => updateItem(index, 'quantity_prescribed', parseInt(e.target.value, 10) || 1)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                              />
                            </div>
                          </div>
                          <div>
                            <input
                              type="text"
                              value={item.notes}
                              onChange={(e) => updateItem(index, 'notes', e.target.value)}
                              placeholder="Original instructions only..."
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
                            />
                          </div>
                        </div>
                      )
                    })}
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
                    {editingId ? 'Save Changes' : 'Create Prescription'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Detail & Partial Dispensing Modal */}
      <AnimatePresence>
        {showDetailModal && selectedPrescription && (
          <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4 print:hidden" variants={backdrop} initial="hidden" animate="visible" exit="exit">
            <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => setShowDetailModal(false)} />
            <motion.div variants={modalAnim} initial="hidden" animate="visible" exit="exit" className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
                <div className="flex items-center gap-3">
                  <h2 className="text-lg font-bold text-slate-900">Prescription #{selectedPrescription.id}</h2>
                  {getStatusBadge(selectedPrescription.status)}
                </div>
                <button type="button" onClick={() => setShowDetailModal(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="space-y-5 p-6">
                {isMeaningfulAllergy(selectedPrescription.customer_allergies) && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <div>
                      <span className="font-bold">Patient Allergy Alert:</span> {selectedPrescription.customer_allergies}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="text-slate-500">Patient</span>
                    <p className="mt-0.5 font-semibold text-slate-900">{selectedPrescription.customer_name || 'Walk-in'}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="text-slate-500">Prescriber</span>
                    <p className="mt-0.5 font-semibold text-slate-900">{selectedPrescription.doctor_name}</p>
                    {selectedPrescription.doctor_license && <p className="text-[11px] text-slate-500">{selectedPrescription.doctor_license}</p>}
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <span className="text-slate-500">Date</span>
                    <p className="mt-0.5 font-semibold text-slate-900">
                      {selectedPrescription.prescription_date ? new Date(selectedPrescription.prescription_date).toLocaleDateString('en-KE') : '—'}
                    </p>
                  </div>
                  {selectedPrescription.hospital && (
                    <div className="rounded-xl bg-slate-50 p-3">
                      <span className="text-slate-500">Hospital / Clinic</span>
                      <p className="mt-0.5 font-medium text-slate-800">{selectedPrescription.hospital}</p>
                    </div>
                  )}
                  {selectedPrescription.diagnosis && (
                    <div className="rounded-xl bg-slate-50 p-3 sm:col-span-2">
                      <span className="text-slate-500">Diagnosis</span>
                      <p className="mt-0.5 font-medium text-slate-800">{selectedPrescription.diagnosis}</p>
                    </div>
                  )}
                </div>

                {selectedPrescription.notes && (
                  <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900">
                    <span className="font-bold">Notes:</span> {selectedPrescription.notes}
                  </div>
                )}

                {/* Per-item partial dispensing table */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                      <Pill className="h-4 w-4 text-emerald-600" />
                      Medications ({selectedPrescription.items?.length || 0})
                    </h4>
                    <span className="text-xs font-semibold text-emerald-700">
                      Remaining Est.: {formatKSh(estimatedTotal)}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {(selectedPrescription.items || []).map((item) => {
                      const stock = Number(item.total_stock ?? 0)
                      const dispensed = Number(dispenseQtys[item.id] ?? item.quantity_dispensed ?? 0)
                      return (
                        <div key={item.id} className="rounded-xl border border-slate-200 p-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-slate-900">
                                {item.brand_name} {item.strength}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {[item.dosage, item.frequency, item.duration].filter(Boolean).join(' • ') || item.generic_name}
                              </p>
                              {item.notes && <p className="mt-0.5 text-[11px] italic text-slate-500">{item.notes}</p>}
                            </div>
                            <div className="text-right text-[11px]">
                              <p className="font-semibold text-slate-800">
                                {formatKSh(Number(item.unit_price || 0), 0)} / unit
                              </p>
                              <p className={stock <= 0 ? 'font-semibold text-red-600' : 'text-emerald-700'}>
                                Stock: {stock}
                              </p>
                            </div>
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs">
                            <span className="text-slate-600">
                              Prescribed: <strong>{item.quantity_prescribed}</strong>
                            </span>
                            <div className="flex items-center gap-2">
                              <label className="text-slate-600">Dispensed:</label>
                              <input
                                type="number"
                                min={item.quantity_dispensed||0}
                                disabled={!!quote||!!pendingRef||!selectedPrescription.clinical_verified}
                                max={item.quantity_prescribed}
                                value={dispensed}
                                onChange={(e) =>
                                  setDispenseQtys((prev) => ({
                                    ...prev,
                                    [item.id]: Math.min(item.quantity_prescribed, Math.max(item.quantity_dispensed||0, parseInt(e.target.value, 10) || 0)),
                                  }))
                                }
                                className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-center font-semibold outline-none focus:border-emerald-500"
                              />
                              <span className="text-slate-400">/ {item.quantity_prescribed}</span>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {receipt&&<div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm"><strong>Verified cash receipt: {receipt.invoice_number}</strong><p>Total: {formatKSh(receipt.total_amount)} · change: {formatKSh(receipt.change_amount)}</p><p>Release only the exact verified batches. Never re-sell them through POS.</p></div>}
                {!selectedPrescription.clinical_verified&&<p className="rounded-lg bg-amber-50 p-3 text-xs">Historical prescription: dispensing is held until prior stock and payments are reconciled. No legacy record is automatically trusted.</p>}
                {clinicalEnabled&&selectedPrescription.clinical_verified&&['active','partial'].includes(selectedPrescription.status)&&!pendingRef&&<div className="space-y-3 border-t pt-4">
                  <label className="block text-sm font-semibold">Dispensing branch <select disabled={!!quote} value={branchId} onChange={e=>setBranchId(Number(e.target.value))} className="ml-2 rounded border px-2 py-1"><option value={0}>Choose branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                  {!quote&&<div className="flex flex-wrap gap-2"><button disabled={dispensing||!branchId} className="rounded bg-emerald-700 p-2 text-white text-sm" onClick={()=>savePartialDispense(selectedPrescription)}>Verify selected quantities</button><button disabled={dispensing||!branchId} className="rounded border p-2 text-sm" onClick={()=>savePartialDispense(selectedPrescription,true)}>Verify all remaining</button></div>}
                  {quote&&<div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs space-y-2">
                    <strong>Exact server allocation: {quote.branch.name}</strong>
                    {quote.lines.map((l:any)=><p key={l.item_id+'-'+l.batch_id}>{l.brand_name} {l.strength} · batch {l.batch_number} · exp. {l.expiry_date} · qty {l.quantity} · {formatKSh(l.unit_price)} / unit</p>)}
                    <p className="font-bold">Total including VAT: {formatKSh(quote.total_amount)}</p>
                    <p>M-Pesa/card not enabled here. Physical cash only. Do not release medicines before a verified receipt.</p>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={clinicalReview} onChange={e=>setClinicalReview(e.target.checked)}/> Licensed pharmacist verified patient, original prescription, dose, interactions, allergies, validity and clinical suitability; no unresolved clinical concern.</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={confirmedBatch} onChange={e=>setConfirmedBatch(e.target.checked)}/> I checked the exact physical batches, expiry and quantities listed.</label>
                    <label className="block">Cash tender (KSh) <input className="rounded border p-1" type="number" min={quote.total_amount} step="0.01" value={paymentCash} onChange={e=>{setPaymentCash(e.target.value);setCashReceived(false)}}/></label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={cashReceived} onChange={e=>setCashReceived(e.target.checked)}/> Actual physical cash received.</label>
                    <div className="flex gap-2"><button className="rounded bg-emerald-700 p-2 text-white font-semibold disabled:opacity-50" disabled={dispensing||!clinicalReview||!confirmedBatch||!cashReceived||Number(paymentCash)<quote.total_amount} onClick={commitDispense}>Commit dispense & cash receipt</button><button className="rounded border p-2" onClick={resetQuote}>Cancel quote</button></div>
                  </div>}
                  {!quote&&<div className="flex gap-2"><input placeholder="Reason to cancel remaining quantities" value={closeReason} onChange={e=>setCloseReason(e.target.value)} className="flex-1 rounded border px-2 py-1 text-xs"/><button className="rounded border px-2 py-1 text-xs text-red-800" disabled={!closeReason.trim()||dispensing} onClick={()=>updateStatus(selectedPrescription,'cancelled')}>Cancel remaining</button></div>}
                </div>}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Printable Dispensing Label Modal */}
      {labelModalOpen && selectedPrescription && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs print:static print:bg-white print:p-0">
          <div className="w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-2xl print:max-w-[80mm] print:rounded-none print:shadow-none">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 print:hidden">
              <h3 className="text-sm font-bold text-slate-900">Dispensing Label Preview</h3>
              <button type="button" onClick={() => setLabelModalOpen(false)} className="rounded p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-5 font-mono text-xs text-slate-900 print:p-2 print:text-[11px]">
              <div className="border-b border-dashed border-slate-800 pb-2 text-center">
                <p className="text-sm font-bold">HAUZRAL PHARMACY</p>
                <p>Kenyatta Avenue, Nairobi</p>
                <p>Rx #{selectedPrescription.id} &bull; {new Date().toLocaleDateString('en-KE')}</p>
              </div>
              <div>
                <p><strong>Patient:</strong> {selectedPrescription.customer_name || 'Walk-in'}</p>
                <p><strong>Prescriber:</strong> Dr. {selectedPrescription.doctor_name}</p>
              </div>
              <div className="space-y-2 border-t border-dashed border-slate-800 pt-2">
                {(selectedPrescription.items || []).map((item, idx) => (
                  <div key={item.id || idx} className="border-b border-dotted border-slate-300 pb-1.5 last:border-b-0">
                    <p className="font-bold">
                      {item.brand_name} {item.strength} (x{item.quantity_prescribed})
                    </p>
                    <p>{[item.dosage, item.frequency, item.duration].filter(Boolean).join(' • ')}</p>
                    {item.notes && <p className="italic">{item.notes}</p>}
                  </div>
                ))}
              </div>
              <p className="border-t border-dashed border-slate-800 pt-2 text-center text-[10px]">
                Keep all medicines out of reach of children.
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3 print:hidden">
              <button type="button" onClick={() => setLabelModalOpen(false)} className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700">
                Close
              </button>
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                <Printer className="h-3.5 w-3.5" /> Print Label
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteTarget && (
          <motion.div className="fixed inset-0 z-[60] flex items-center justify-center p-4 print:hidden" variants={backdrop} initial="hidden" animate="visible" exit="exit">
            <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs" onClick={() => !deleting && setDeleteTarget(null)} />
            <motion.div variants={modalAnim} initial="hidden" animate="visible" exit="exit" className="relative w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-2xl">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-100">
                <Trash2 className="h-6 w-6 text-red-600" />
              </div>
              <h3 className="mb-2 text-lg font-bold text-slate-900">Delete Prescription #{deleteTarget.id}?</h3>
              <p className="mb-6 text-sm text-slate-500">
                Prescriptions already linked to completed POS sales cannot be deleted.
              </p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleting}
                  className="flex-1 rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmDelete}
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
