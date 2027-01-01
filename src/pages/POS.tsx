import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useSearchParams, useLocation, Link } from 'react-router-dom'
import {
  Search,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  X,
  CreditCard,
  Smartphone,
  Banknote,
  FileText,
  User,
  Printer,
  CheckCircle,
  AlertTriangle,
  Package,
  Clock,
  RotateCcw,
  Pill,
  ShieldAlert,
  Sparkles,
  Copy,
  Loader2,
  ChevronDown,
  ChevronUp,
  Keyboard,
} from 'lucide-react'
import { get, post } from '../utils/api'
import { useAuth } from '../context/AuthContext'
import type { Medicine, Customer, Prescription } from '../types'
import { isMeaningfulAllergy, formatKSh } from '../utils/clinical'
import toast from 'react-hot-toast'
import POSNavigation from '../components/POSNavigation'
import RetailCheckout from '../components/RetailCheckout'
import StationLockScreen from '../components/StationLockScreen'

interface CartItem {
  id: string
  medicine_id: number
  batch_id: number
  batch_number: string
  medicine_name: string
  generic_name: string
  strength: string
  dosage_form: string
  quantity: number
  unit_price: number
  vat_rate: number
  subtotal: number
  max_quantity: number
}

interface HeldSale {
  id: string
  savedAt: string
  items: CartItem[]
  customer: Customer | null
  prescription: Prescription | null
  discount: number
  discountType: 'amount' | 'percent'
}

interface Category {
  id: number
  name: string
}

interface InteractionAlert {
  severity: 'severe' | 'moderate' | 'minor' | string
  drugs: string[]
  description: string
  recommendation: string
}

interface InteractionCheckResult {
  has_interactions: boolean
  summary: string
  alerts: InteractionAlert[]
  source?: string
  ai_note?: string
}

interface SaleResult {
  id: number
  invoice_number: string
  subtotal: number
  discount_amount: number
  vat_amount: number
  total: number
  amount_paid: number
  change_amount: number
  payment_method: string
  payment_reference?: string
  customer_name?: string
  items: Array<{
    medicine_name: string
    strength?: string
    quantity: number
    unit_price: number
    vat_rate?: number
    subtotal: number
  }>
  created_at: string
}

type PaymentMethod = 'cash' | 'mpesa' | 'card' | 'insurance' | 'credit'

export default function POS() {
  const { user, isLocked } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()

  // Product search state
  const [branches,setBranches]=useState<{id:number;name:string}[]>([])
  const [branchId,setBranchId]=useState<number|null>(null)
  useEffect(()=>{
    get<{id:number;name:string}[]>('/pos/branches').then(list=>{
      setBranches(list);if(list.length===1)setBranchId(list[0].id)
    }).catch(()=>toast.error('Could not load active branches'))
  },[])
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<Medicine[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState('')
  const [categories, setCategories] = useState<Category[]>([])
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out'>('all')

  // Cart & persistent held sales
  const [cartItems, setCartItems] = useState<CartItem[]>([])
  const [heldSales, setHeldSales] = useState<HeldSale[]>([])
  const [showHeldMenu, setShowHeldMenu] = useState(false)

  // Customer state
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [customerSearch, setCustomerSearch] = useState('')
  const [customerResults, setCustomerResults] = useState<Customer[]>([])
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false)

  // Prescription state
  const [prescription, setPrescription] = useState<Prescription | null>(null)
  const [prescriptionSearch, setPrescriptionSearch] = useState('')
  const [prescriptionResults, setPrescriptionResults] = useState<Prescription[]>([])
  const [showPrescriptionDropdown, setShowPrescriptionDropdown] = useState(false)

  // Payment state
  const [discount, setDiscount] = useState(0)
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash')
  const [retailAvailable,setRetailAvailable]=useState(false)
  const [retailBlocking,setRetailBlocking]=useState(false)
  const [amountPaid, setAmountPaid] = useState('')
  const [processing, setProcessing] = useState(false)
  const [openShift, setOpenShift] = useState<{ id?: number; opening_float?: number } | null>(null)

  // Shift modal (replaces window.prompt)
  const [shiftModalMode, setShiftModalMode] = useState<'open' | 'close' | null>(null)
  const [shiftAmountInput, setShiftAmountInput] = useState('0')
  const [shiftSubmitting, setShiftSubmitting] = useState(false)

  // Drug interaction state
  const [interactionResult, setInteractionResult] = useState<InteractionCheckResult | null>(null)
  const [checkingInteractions, setCheckingInteractions] = useState(false)
  const [alertsExpanded, setAlertsExpanded] = useState(true)

  // Counseling slip modal
  const [counselingOpen, setCounselingOpen] = useState(false)
  const [counselingLoading, setCounselingLoading] = useState(false)
  const [counselingText, setCounselingText] = useState('')
  const [counselingError, setCounselingError] = useState('')

  // Sale result modal & print mode
  const [saleResult, setSaleResult] = useState<SaleResult | null>(null)
  const [showSaleModal, setShowSaleModal] = useState(false)
  const [printMode, setPrintMode] = useState<'receipt' | 'counseling'>('receipt')

  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const interactionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const heldMenuRef = useRef<HTMLDivElement>(null)

  // Held carts can contain customer and prescription information; memory only, erased on unmount.
  const [cashReceived,setCashReceived]=useState(false)
  const pendingKey = 'hauzral_cash_ref_'+(user?.id??'unknown')
  const pendingSale = useRef<{id:string; fingerprint:string}|null>(null)
  const [pendingRef,setPendingRef]=useState<string|null>(()=>null)
  useEffect(()=>{
    try{localStorage.removeItem('hauzral_held_sales');setPendingRef(sessionStorage.getItem(pendingKey))}catch{}
  },[pendingKey])
  const clearPending=()=>{
    pendingSale.current=null
    setPendingRef(null)
    try{sessionStorage.removeItem(pendingKey)}catch{}
  }

  useEffect(() => {
    get<{ id?: number; opening_float?: number } | null>('/pos/shift/current')
      .then(setOpenShift)
      .catch(() => setOpenShift(null))
  }, [])

  useEffect(() => {
    get<Category[]>('/medicines/categories')
      .then((res) => setCategories(Array.isArray(res) ? res : []))
      .catch(() => setCategories([]))
  }, [])

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (heldMenuRef.current && !heldMenuRef.current.contains(e.target as Node)) {
        setShowHeldMenu(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [])

  // Add to cart helper
  const addToCart = useCallback((medicine: Medicine, qtyToAdd = 1) => {
    const stock = medicine.total_stock ?? medicine.current_stock ?? 0
    if (stock <= 0) {
      toast.error(`${medicine.brand_name || medicine.name} is out of stock`)
      return
    }
    const price = Number(medicine.unit_price ?? medicine.default_selling_price ?? 0)
    const vatRate = Number.isFinite(Number(medicine.vat_rate)) ? Math.max(0, Number(medicine.vat_rate)) : 16
    const medName = medicine.brand_name || medicine.name

    setCartItems((items) => {
      const existing = items.find((item) => item.medicine_id === medicine.id)
      if (existing) {
        const nextQty = Math.min(existing.max_quantity, existing.quantity + qtyToAdd)
        if (existing.quantity >= existing.max_quantity) {
          toast.error('Maximum available stock reached')
          return items
        }
        return items.map((item) =>
          item.medicine_id === medicine.id
            ? { ...item, quantity: nextQty, subtotal: nextQty * item.unit_price }
            : item
        )
      }
      const initialQty = Math.min(stock, Math.max(1, qtyToAdd))
      return [
        ...items,
        {
          id: `cart-${medicine.id}-${Date.now()}`,
          medicine_id: medicine.id,
          batch_id: medicine.batches?.[0]?.id || 0,
          batch_number: medicine.batches?.[0]?.batch_number || 'FEFO',
          medicine_name: medName,
          generic_name: medicine.generic_name || '',
          strength: medicine.strength || '',
          dosage_form: medicine.dosage_form || '',
          quantity: initialQty,
          unit_price: price,
          vat_rate: vatRate,
          subtotal: initialQty * price,
          max_quantity: stock,
        },
      ]
    })
    toast.success(`Added ${medName} to cart`)
  }, [])

  // Preload customer_id or prescription_id from query params or navigation state
  useEffect(() => {
    const state = (location.state as { customerId?: number; prescriptionId?: number } | null) || null
    const custIdParam = searchParams.get('customer_id') || (state?.customerId ? String(state.customerId) : null)
    const rxIdParam = searchParams.get('prescription_id') || (state?.prescriptionId ? String(state.prescriptionId) : null)

    if (!custIdParam && !rxIdParam) return

    let cleared = false
    const clearParams = () => {
      if (cleared) return
      cleared = true
      const next = new URLSearchParams(searchParams)
      next.delete('customer_id')
      next.delete('prescription_id')
      setSearchParams(next, { replace: true })
    }

    if (rxIdParam) {
      get<Prescription>(`/prescriptions/${encodeURIComponent(rxIdParam)}`)
        .then(async (rx) => {
          setPrescription(rx)
          if (rx.customer_id) {
            const cust = await get<Customer>(`/customers/${rx.customer_id}`).catch(() => null)
            if (cust) setCustomer(cust)
          }
          const newItems: CartItem[] = []
          const outOfStockNames: string[] = []
          for (const item of rx.items || []) {
            const remaining = Math.max(0, (item.quantity_prescribed || 0) - (item.quantity_dispensed || 0))
            if (remaining <= 0) continue
            const stock = Number(item.total_stock ?? 0)
            if (stock <= 0) {
              outOfStockNames.push(item.brand_name)
              continue
            }
            const qty = Math.min(remaining, stock)
            const unitPrice = Number(item.unit_price ?? 0)
            const vatRate = Number.isFinite(Number(item.vat_rate)) ? Math.max(0, Number(item.vat_rate)) : 16
            newItems.push({
              id: `rx-${rx.id}-${item.medicine_id}-${Date.now()}`,
              medicine_id: item.medicine_id,
              batch_id: 0,
              batch_number: 'FEFO',
              medicine_name: item.brand_name,
              generic_name: item.generic_name || '',
              strength: item.strength || '',
              dosage_form: item.dosage_form || '',
              quantity: qty,
              unit_price: unitPrice,
              vat_rate: vatRate,
              subtotal: qty * unitPrice,
              max_quantity: stock,
            })
          }
          if (newItems.length > 0) {
            setCartItems(newItems)
            toast.success(`Loaded Rx #${rx.id} (${newItems.length} item${newItems.length === 1 ? '' : 's'}) into cart`)
          } else {
            toast.error(`Rx #${rx.id} has no remaining in-stock items to dispense`)
          }
          if (outOfStockNames.length > 0) {
            toast.error(`Out of stock: ${outOfStockNames.join(', ')}`)
          }
          clearParams()
        })
        .catch(() => toast.error('Could not load linked prescription'))
    } else if (custIdParam) {
      get<Customer>(`/customers/${encodeURIComponent(custIdParam)}`)
        .then((cust) => {
          setCustomer(cust)
          toast.success(`Selected customer: ${cust.name}`)
          clearParams()
        })
        .catch(() => toast.error('Could not load selected customer'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // Fetch medicines
  const fetchMedicines = useCallback(async (query: string, categoryId: string) => {
    if(!branchId){setSearchResults([]);return}
    setSearchLoading(true)
    try {
      const params = new URLSearchParams({ limit: '50',branch_id:String(branchId) })
      if (categoryId) params.set('category_id', categoryId)
      if (query.trim()) params.set('search', query.trim())
      const res = await get<{ medicines?: Medicine[] } | Medicine[]>(`/pos/catalog?${params.toString()}`)
      setSearchResults(Array.isArray(res) ? res : res?.medicines || [])
    } catch {
      toast.error('Failed to search medicines')
    } finally {
      setSearchLoading(false)
    }
  }, [branchId])

  useEffect(() => {
    fetchMedicines(searchQuery, selectedCategory)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCategory,branchId])

  const handleSearch = (query: string) => {
    setSearchQuery(query)
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current)
    searchTimeoutRef.current = setTimeout(() => {
      fetchMedicines(query, selectedCategory)
    }, 220)
  }

  // Barcode Enter-to-add
  const handleSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter'||!branchId) return
    const q = searchQuery.trim()
    if (!q) return
    e.preventDefault()

    const exactLocal = searchResults.find(
      (m) => (m.barcode && m.barcode.toLowerCase() === q.toLowerCase())
    )
    if (exactLocal) {
      addToCart(exactLocal)
      setSearchQuery('')
      fetchMedicines('', selectedCategory)
      return
    }
    if (searchResults.length === 1) {
      addToCart(searchResults[0])
      setSearchQuery('')
      fetchMedicines('', selectedCategory)
      return
    }

    try {
      const res = await get<{ medicines?: Medicine[] } | Medicine[]>(
        `/pos/catalog?branch_id=${branchId}&search=${encodeURIComponent(q)}&limit=10`
      )
      const list = Array.isArray(res) ? res : res?.medicines || []
      const exact = list.find((m) => m.barcode && m.barcode.toLowerCase() === q.toLowerCase())
      if (exact || list.length === 1) {
        addToCart(exact || list[0])
        setSearchQuery('')
        fetchMedicines('', selectedCategory)
      } else {
        setSearchResults(list)
      }
    } catch {
      // ignore
    }
  }

  // Clinical data must never be sent to an external AI without a separately approved workflow.
  // Customer search
  const handleCustomerSearch = async (query: string) => {
    setCustomerSearch(query)
    if (query.length < 2) {
      setCustomerResults([])
      return
    }
    try {
      const res = await get<Customer[] | { customers?: Customer[] }>(
        `/customers?search=${encodeURIComponent(query)}&limit=10`
      )
      const list = Array.isArray(res) ? res : res?.customers || []
      setCustomerResults(list)
      setShowCustomerDropdown(true)
    } catch {
      setCustomerResults([])
    }
  }

  // Prescription search
  const handlePrescriptionSearch = async (query: string) => {
    setPrescriptionSearch(query)
    if (query.length < 1) {
      setPrescriptionResults([])
      return
    }
    try {
      const res = await get<Prescription[] | { prescriptions?: Prescription[] }>(
        `/prescriptions?search=${encodeURIComponent(query)}&limit=10`
      )
      const list = Array.isArray(res) ? res : res?.prescriptions || []
      setPrescriptionResults(list)
      setShowPrescriptionDropdown(true)
    } catch {
      setPrescriptionResults([])
    }
  }

  const updateQuantity = (itemId: string, newQty: number) => {
    if (newQty <= 0) {
      setCartItems((items) => items.filter((item) => item.id !== itemId))
      return
    }
    setCartItems((items) =>
      items.map((item) => {
        if (item.id !== itemId) return item
        if (newQty > item.max_quantity) {
          toast.error('Cannot exceed available stock')
          return item
        }
        return { ...item, quantity: newQty, subtotal: newQty * item.unit_price }
      })
    )
  }

  const clearCart = useCallback(() => {
    setCartItems([])
    setCustomer(null)
    setCustomerSearch('')
    setPrescription(null)
    setPrescriptionSearch('')
    setDiscount(0)
    setDiscountType('amount')
    setAmountPaid('')
    setPaymentMethod('cash')
    setInteractionResult(null)
  }, [])

  const holdSale = useCallback(() => {
    if (cartItems.length === 0) {
      toast.error('Cart is empty')
      return
    }
    const newHeld: HeldSale = {
      id: `hold-${Date.now()}`,
      savedAt: new Date().toISOString(),
      items: cartItems,
      customer,
      prescription,
      discount,
      discountType,
    }
    setHeldSales((prev) => [newHeld, ...prev])
    clearCart()
    toast.success('Sale held & saved')
  }, [cartItems, customer, prescription, discount, discountType, clearCart])

  const recallHeldSale = (heldId: string) => {
    if (cartItems.length > 0) {
      toast.error('Hold or clear the current cart first')
      return
    }
    const found = heldSales.find((h) => h.id === heldId)
    if (!found) return
    setCartItems(found.items)
    setCustomer(found.customer)
    setPrescription(found.prescription)
    setDiscount(found.discount)
    setDiscountType(found.discountType)
    setHeldSales((prev) => prev.filter((h) => h.id !== heldId))
    setShowHeldMenu(false)
    toast.success('Held sale restored')
  }

  const deleteHeldSale = (heldId: string) => {
    setHeldSales((prev) => prev.filter((h) => h.id !== heldId))
    toast.success('Held sale removed')
  }

  // Per-item VAT calculations matching server logic
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
  const subtotal = round2(cartItems.reduce((sum, item) => sum + item.subtotal, 0))
  const discountAmount =
    discountType === 'percent'
      ? round2(subtotal * (Math.min(100, Math.max(0, discount)) / 100))
      : round2(Math.min(Math.max(0, discount), subtotal))
  const discountRatio = subtotal > 0 ? discountAmount / subtotal : 0
  const vat = round2(
    cartItems.reduce((sum, item) => {
      const lineTaxable = Math.max(0, item.subtotal - item.subtotal * discountRatio)
      return sum + lineTaxable * (item.vat_rate / 100)
    }, 0)
  )
  const total = round2(Math.max(0, subtotal - discountAmount) + vat)

  const amountPaidNum = parseFloat(amountPaid) || 0
  const change = paymentMethod === 'cash' && amountPaidNum > total ? round2(amountPaidNum - total) : 0

  useEffect(() => {
    setCashReceived(false)
  }, [total, paymentMethod])

  const showVerifiedReceipt=(res:any)=>{
    if(res?.status!=='completed'||!(res?.payment_method==='cash'||(['mpesa','card'].includes(res?.payment_method)&&res?.provider_verified===true&&!res?.reconciliation_required))||!Number.isInteger(res.id)||res.id<=0||
      typeof res.invoice_number!=='string'||typeof res.payment_reference!=='string'||
      !['subtotal','discount_amount','vat_amount','total_amount','amount_paid','change_amount'].every(k=>typeof res[k]==='number'&&Number.isFinite(res[k]))||
      !Array.isArray(res.items)||res.items.length===0) throw new Error('Receipt not verified. Check this same reference.')
    const snapshot:SaleResult={
      id:res.id,invoice_number:res.invoice_number,subtotal:res.subtotal,discount_amount:res.discount_amount,
      vat_amount:res.vat_amount,total:res.total_amount,amount_paid:res.amount_paid,change_amount:res.change_amount,
      payment_method:res.payment_method,payment_reference:res.payment_reference,
      items:res.items.map((it:any)=>({medicine_name:it.brand_name||it.medicine_name,strength:it.strength||'',quantity:Number(it.quantity),unit_price:Number(it.unit_price),vat_rate:Number(it.vat_rate),subtotal:Number(it.subtotal)})),created_at:res.created_at
    }
    clearPending();setSaleResult(snapshot);setShowSaleModal(true);clearCart();setCashReceived(false)
    fetchMedicines(searchQuery,selectedCategory)
    toast.success('Verified receipt '+snapshot.invoice_number)
  }
  const checkPreviousSale=async()=>{
    if(!pendingRef)return
    setProcessing(true)
    try{showVerifiedReceipt(await get('/pos/receipt/'+encodeURIComponent(pendingRef)))}
    catch(err){toast.error(err instanceof Error?err.message:'Receipt not confirmed. Do not create another charge.') }
    finally{setProcessing(false)}
  }
  const completeSale = useCallback(async () => {
    if(processing)return
    if(retailBlocking){toast.error('Recover the existing merchant checkout before starting a new sale.');return}
    if (cartItems.length === 0) { toast.error('Cart is empty'); return }
    if(!branchId){toast.error('Choose an active branch.');return}
    if(paymentMethod!=='cash'){toast.error('Use the secure merchant payment panel. No payment confirmation is simulated.');return}
    if(customer||prescription){toast.error('Linked clinical/customer sales are held until dispensing safeguards are verified.');return}
    if(!cashReceived||!amountPaid||amountPaidNum<total){toast.error('Enter and confirm the physical cash received.');return}
    const payload={
      items:cartItems.map(item=>({medicine_id:item.medicine_id,quantity:item.quantity})),
      payment_method:'cash', discount:discountType==='percent'?Math.min(100,Math.max(0,discount)):discountAmount,
      discount_type:discountType,amount_paid:amountPaidNum,expected_total:total,cash_received:true,branch_id:branchId
    }
    const fingerprint=JSON.stringify(payload)
    if(pendingRef&&!pendingSale.current){toast.error('Check the saved receipt reference before starting a new sale.');return}
    if(pendingSale.current&&pendingSale.current.fingerprint!==fingerprint){toast.error('Previous sale is unresolved. Check its receipt; do not change the cart and charge again.');return}
    if(!pendingSale.current){
      pendingSale.current={id:crypto.randomUUID(),fingerprint};setPendingRef(pendingSale.current.id)
      try{sessionStorage.setItem(pendingKey,pendingSale.current.id)}catch{}
    }
    setProcessing(true)
    try{
      const result=await post('/pos/sale',{...payload,client_request_id:pendingSale.current.id})
      showVerifiedReceipt(result)
    }catch(err){
      const code=(err as Error&{status?:number})?.status
      if(code===400||code===403||code===415)clearPending()
      toast.error(err instanceof Error?err.message:'Sale not confirmed. Check the existing reference.')
    }finally{setProcessing(false)}
  },[cartItems,paymentMethod,customer,prescription,cashReceived,amountPaid,amountPaidNum,total,discountType,discount,discountAmount,pendingRef,pendingKey,processing,retailBlocking,branchId,clearCart,fetchMedicines,searchQuery,selectedCategory])

  // Keyboard shortcuts: F2 search, F4 hold, F8 pay, Esc close modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked) return
      if (e.key === 'F2') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      } else if (e.key === 'F4') {
        e.preventDefault()
        holdSale()
      } else if (e.key === 'F8') {
        e.preventDefault()
        if (!processing && cartItems.length > 0 && !showSaleModal) completeSale()
      } else if (e.key === 'Escape') {
        setShowSaleModal(false)
        setCounselingOpen(false)
        setShiftModalMode(null)
        setShowHeldMenu(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isLocked, holdSale, completeSale, processing, cartItems.length, showSaleModal])

  // Shift actions (in-app modal)
  const submitShiftModal = async (e: React.FormEvent) => {
    e.preventDefault()
    const amount = Number(shiftAmountInput)
    if (!Number.isFinite(amount) || amount < 0) {
      toast.error('Enter a valid cash amount')
      return
    }
    setShiftSubmitting(true)
    try {
      if (shiftModalMode === 'open') {
        const shift = await post<any>('/pos/shift/open', { opening_float: amount, branch_id: branchId })
        setOpenShift(shift)
        toast.success('Cashier shift opened')
      } else {
        const shift = await post<any>('/pos/shift/close', { closing_cash: amount })
        setOpenShift(null)
        const diff = Number(shift?.difference || 0)
        toast.success(diff === 0 ? 'Shift closed and reconciled' : `Shift closed (variance: ${formatKSh(diff)})`)
      }
      setShiftModalMode(null)
      setShiftAmountInput('0')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Shift action failed')
    } finally {
      setShiftSubmitting(false)
    }
  }

  // Generate Patient Counseling Slip
  const openCounselingSlip = async () => {
    const sourceItems = saleResult?.items?.length ? saleResult.items : cartItems
    if (sourceItems.length === 0) return
    setCounselingOpen(true)
    setCounselingLoading(true)
    setCounselingError('')
    setCounselingText('')
    try {
      const res = await post<{ counseling: string }>('/ai/counseling', {
        medicines: sourceItems.map((it) => `${it.medicine_name}${it.strength ? ` ${it.strength}` : ''}`),
        patient_name: saleResult?.customer_name || customer?.name || 'Patient',
      })
      setCounselingText(res.counseling || '')
    } catch (err) {
      setCounselingError(err instanceof Error ? err.message : 'Failed to generate counseling slip')
    } finally {
      setCounselingLoading(false)
    }
  }

  const triggerPrint = (mode: 'receipt' | 'counseling') => {
    setPrintMode(mode)
    setTimeout(() => window.print(), 60)
  }

  const copyReceiptText = () => {
    if (!saleResult) return
    const lines = [
      '==================================',
      'HAUZRAL PHARMACY & HEALTHCARE POS',
      'Kenyatta Avenue, Nairobi',
      'PPB Reg Lic: PPB/RET/2026/04918',
      '==================================',
      `Invoice #: ${saleResult.invoice_number}`,
      `Date: ${new Date(saleResult.created_at).toLocaleString('en-KE')}`,
      `Cashier: ${user?.full_name || user?.username || 'Staff'}`,
      saleResult.customer_name ? `Patient: ${saleResult.customer_name}` : '',
      '----------------------------------',
      ...saleResult.items.map(
        (it) =>
          `${it.medicine_name} ${it.strength || ''} x${it.quantity} @ ${it.unit_price.toFixed(2)} = ${it.subtotal.toFixed(2)}${
            it.vat_rate === 0 ? ' (EXEMPT)' : ''
          }`
      ),
      '----------------------------------',
      `Subtotal: ${formatKSh(saleResult.subtotal)}`,
      saleResult.discount_amount > 0 ? `Discount: -${formatKSh(saleResult.discount_amount)}` : '',
      `VAT: ${formatKSh(saleResult.vat_amount)}`,
      `TOTAL: ${formatKSh(saleResult.total)}`,
      `Payment: ${saleResult.payment_method.toUpperCase()}${saleResult.payment_reference ? ` (${saleResult.payment_reference})` : ''}`,
      `Tendered: ${formatKSh(saleResult.amount_paid)}`,
      saleResult.change_amount > 0 ? `Change: ${formatKSh(saleResult.change_amount)}` : '',
      '==================================',
      'Thank you for choosing Hauzral Pharmacy!',
    ].filter(Boolean)
    navigator.clipboard.writeText(lines.join('\n'))
    toast.success('Thermal receipt copied!')
  }

  const displayedResults = searchResults.filter((med) => {
    const stock = med.total_stock ?? med.current_stock ?? 0
    const threshold = med.reorder_level ?? 10
    if (stockFilter === 'low') return stock > 0 && stock <= threshold
    if (stockFilter === 'out') return stock <= 0
    return true
  })

  const lowStockCount = searchResults.filter((m) => {
    const s = m.total_stock ?? m.current_stock ?? 0
    return s > 0 && s <= (m.reorder_level ?? 10)
  }).length
  const outOfStockCount = searchResults.filter((m) => (m.total_stock ?? m.current_stock ?? 0) <= 0).length
  const hasCustomerAllergy = isMeaningfulAllergy(customer?.allergies)

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-slate-100">
      <POSNavigation />
      {user&&<RetailCheckout key={user.id} userId={user.id} branchId={branchId} canManage={['admin','manager'].includes(user.role)}
        method={paymentMethod} items={cartItems.map(item=>({medicine_id:item.medicine_id,quantity:item.quantity}))}
        total={total} discount={discountType==='percent'?Math.min(100,Math.max(0,discount)):discountAmount} discountType={discountType}
        linked={!!customer||!!prescription} cashPending={!!pendingRef} onReceipt={showVerifiedReceipt}
        onAvailable={setRetailAvailable} onBlocking={setRetailBlocking}/>}

      <div className="flex min-h-0 flex-1 overflow-hidden print:hidden">
        {/* LEFT - Product Catalog */}
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* One physical location per checkout. Held and unresolved carts cannot move branches. */}
          <div className="flex items-center gap-2 border-b bg-white px-4 py-2 text-sm text-slate-700">
            <label htmlFor="pos-branch">Branch</label>
            <select id="pos-branch" value={branchId??''} disabled={processing||retailBlocking||!!pendingRef||cartItems.length>0||heldSales.length>0} onChange={e=>setBranchId(e.target.value?Number(e.target.value):null)} className="rounded border px-2 py-1">
              <option value="">Choose branch</option>{branches.map(b=><option value={b.id} key={b.id}>{b.name}</option>)}
            </select>
            <span className="text-xs">Only the next unexpired batch is shown. Refresh after selling that batch.</span>
          </div>
          {/* Sub-header toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
            <div className="relative min-w-[240px] flex-1">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => handleSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Scan barcode or search medicine name / generic... (F2)"
                className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pl-10 pr-24 text-sm text-slate-900 outline-none transition focus:border-emerald-500 focus:bg-white focus:ring-2 focus:ring-emerald-500/20"
              />
              {searchLoading ? (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-emerald-600" size={18} />
              ) : (
                <span className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 sm:inline">
                  Enter = Add
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden items-center gap-1 rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-medium text-slate-500 xl:flex">
                <Keyboard size={13} /> F2 Search &bull; F4 Hold &bull; F8 Pay
              </span>
              {openShift ? (
                <button
                  type="button"
                  onClick={() => {
                    setShiftAmountInput('0')
                    setShiftModalMode('close')
                  }}
                  className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-100"
                >
                  Close Shift
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setShiftAmountInput('0')
                    setShiftModalMode('open')
                  }}
                  className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700"
                >
                  Open Shift
                </button>
              )}
            </div>
          </div>

          {/* Categories & Stock Filters */}
          <div className="border-b border-slate-200 bg-white px-4 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex max-w-3xl gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('')}
                  className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition ${
                    selectedCategory === ''
                      ? 'bg-emerald-700 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  All Categories
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() =>
                      setSelectedCategory(String(cat.id) === selectedCategory ? '' : String(cat.id))
                    }
                    className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition ${
                      selectedCategory === String(cat.id)
                        ? 'bg-emerald-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setStockFilter('all')}
                  className={`rounded px-2 py-0.5 font-medium transition ${
                    stockFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('low')}
                  className={`flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
                    stockFilter === 'low' ? 'bg-amber-500 text-white shadow-sm' : 'text-amber-700 hover:bg-amber-50'
                  }`}
                >
                  <AlertTriangle size={11} />
                  Low ({lowStockCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('out')}
                  className={`rounded px-2 py-0.5 font-medium transition ${
                    stockFilter === 'out' ? 'bg-red-600 text-white shadow-sm' : 'text-red-700 hover:bg-red-50'
                  }`}
                >
                  Out ({outOfStockCount})
                </button>
              </div>
            </div>
          </div>

          {/* Product Grid */}
          <div className="flex-1 overflow-y-auto p-4">
            {displayedResults.length === 0 && !searchLoading ? (
              <div className="flex h-64 flex-col items-center justify-center text-slate-500">
                <Package size={44} className="mb-3 text-slate-300" />
                <p className="text-base font-medium">No medicines match your search</p>
                {stockFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setStockFilter('all')}
                    className="mt-3 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                  >
                    Show All Medicines
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {displayedResults.map((medicine) => {
                  const stock = medicine.total_stock ?? medicine.current_stock ?? 0
                  const outOfStock = stock <= 0
                  const lowStock = stock > 0 && stock <= (medicine.reorder_level ?? 10)
                  const isExempt = Number(medicine.vat_rate ?? 16) === 0

                  return (
                    <div
                      key={medicine.id}
                      onClick={() => !outOfStock && addToCart(medicine)}
                      className={`group relative overflow-hidden rounded-xl border bg-white shadow-xs transition ${
                        outOfStock
                          ? 'border-red-200 bg-red-50/20 opacity-80'
                          : lowStock
                          ? 'cursor-pointer border-amber-300 hover:border-amber-400 hover:shadow-md'
                          : 'cursor-pointer border-slate-200 hover:border-emerald-400 hover:shadow-md'
                      }`}
                    >
                      {outOfStock && (
                        <div className="bg-red-600 py-0.5 text-center text-[10px] font-bold uppercase tracking-wider text-white">
                          Out of Stock
                        </div>
                      )}
                      {!outOfStock && lowStock && (
                        <div className="bg-amber-500 py-0.5 text-center text-[10px] font-bold uppercase tracking-wider text-white">
                          Low Stock
                        </div>
                      )}

                      <div
                        className={`relative flex h-16 items-center justify-center ${
                          outOfStock
                            ? 'bg-red-50'
                            : lowStock
                            ? 'bg-amber-50'
                            : 'bg-gradient-to-br from-emerald-50 to-teal-50'
                        }`}
                      >
                        <Pill
                          size={26}
                          className={
                            outOfStock ? 'text-red-300' : lowStock ? 'text-amber-400' : 'text-emerald-500'
                          }
                        />
                        {isExempt && (
                          <span className="absolute right-1.5 top-1.5 rounded bg-emerald-700/90 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                            0% VAT
                          </span>
                        )}
                      </div>

                      <div className="p-3">
                        <h3
                          className="truncate text-sm font-semibold text-slate-900"
                          title={medicine.brand_name || medicine.name}
                        >
                          {medicine.brand_name || medicine.name}
                        </h3>
                        {medicine.generic_name && (
                          <p className="truncate text-xs text-slate-500">{medicine.generic_name}</p>
                        )}
                        <p className="mt-0.5 truncate text-[11px] text-slate-400">
                          {medicine.strength} {medicine.dosage_form}
                        </p>

                        <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2">
                          <span className="text-sm font-bold text-emerald-700">
                            {formatKSh(medicine.unit_price ?? medicine.default_selling_price, 0)}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              outOfStock
                                ? 'bg-red-100 text-red-700'
                                : lowStock
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {outOfStock ? '0 left' : `${stock} left`}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            addToCart(medicine)
                          }}
                          disabled={outOfStock}
                          className={`mt-2 w-full rounded-lg py-1.5 text-xs font-semibold transition ${
                            outOfStock
                              ? 'cursor-not-allowed border border-slate-200 bg-slate-100 text-slate-400'
                              : lowStock
                              ? 'bg-amber-600 text-white hover:bg-amber-700'
                              : 'bg-emerald-600 text-white hover:bg-emerald-700'
                          }`}
                        >
                          {outOfStock ? 'Depleted' : 'Add to Cart'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT - Cart & Checkout */}
        <div className="flex w-[400px] shrink-0 flex-col overflow-hidden border-l border-slate-200 bg-white xl:w-[440px]">
          {/* Cart Header */}
          <div className="flex items-center justify-between border-b border-slate-200 bg-emerald-50/60 px-4 py-3">
            <div className="flex items-center gap-2">
              <ShoppingCart size={18} className="text-emerald-700" />
              <span className="font-semibold text-slate-900">
                Cart ({cartItems.length} {cartItems.length === 1 ? 'item' : 'items'})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {heldSales.length > 0 && (
                <div ref={heldMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setShowHeldMenu((v) => !v)}
                    className="flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-200"
                  >
                    <Clock size={13} />
                    {heldSales.length} Held
                  </button>
                  {showHeldMenu && (
                    <div className="absolute right-0 top-full z-40 mt-1.5 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
                      <div className="border-b border-slate-100 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Saved Held Sales
                      </div>
                      <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
                        {heldSales.map((held) => (
                          <div key={held.id} className="flex items-center justify-between px-3 py-2 hover:bg-slate-50">
                            <button
                              type="button"
                              onClick={() => recallHeldSale(held.id)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <p className="truncate text-xs font-semibold text-slate-800">
                                {held.customer ? held.customer.name : `${held.items.length} item(s)`}
                              </p>
                              <p className="text-[10px] text-slate-500">
                                {held.items.length} items &bull;{' '}
                                {new Date(held.savedAt).toLocaleTimeString('en-KE', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteHeldSale(held.id)}
                              aria-label="Delete held sale"
                              className="ml-2 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={holdSale}
                disabled={cartItems.length === 0}
                className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-40"
              >
                <Clock size={13} />
                Hold
              </button>
              <button
                type="button"
                onClick={clearCart}
                disabled={cartItems.length === 0 && !customer && !prescription}
                className="flex items-center gap-1 rounded-lg bg-red-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-40"
              >
                <RotateCcw size={13} />
                Clear
              </button>
            </div>
          </div>

          {/* Allergy & Drug Interaction Banners */}
          {(hasCustomerAllergy || checkingInteractions || interactionResult?.has_interactions) && (
            <div className="space-y-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
              {hasCustomerAllergy && (
                <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900">
                  <ShieldAlert size={15} className="mt-0.5 shrink-0 text-red-600" />
                  <div>
                    <span className="font-bold">Patient Allergy Alert:</span> {customer?.allergies}
                  </div>
                </div>
              )}
              {checkingInteractions && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-medium text-emerald-800">
                  <Loader2 size={12} className="animate-spin" />
                  Checking cart for drug interactions...
                </div>
              )}
              {!checkingInteractions && interactionResult?.has_interactions && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    interactionResult.alerts.some((a) => a.severity === 'severe')
                      ? 'border-red-300 bg-red-50 text-red-900'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setAlertsExpanded((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 text-left font-bold"
                  >
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle size={14} />
                      {interactionResult.alerts.length} Clinical Alert
                      {interactionResult.alerts.length === 1 ? '' : 's'} Detected
                    </span>
                    {alertsExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  {alertsExpanded && (
                    <div className="mt-1.5 space-y-1.5">
                      {interactionResult.alerts.map((al, idx) => (
                        <div key={idx} className="rounded bg-white/75 p-2 text-[11px] leading-snug">
                          <div className="flex items-center justify-between gap-1 font-semibold">
                            <span>{al.drugs?.join(' + ')}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                                al.severity === 'severe'
                                  ? 'bg-red-600 text-white'
                                  : al.severity === 'moderate'
                                  ? 'bg-amber-500 text-white'
                                  : 'bg-slate-600 text-white'
                              }`}
                            >
                              {al.severity}
                            </span>
                          </div>
                          <p className="mt-0.5 text-slate-700">{al.description}</p>
                          <p className="mt-0.5 font-medium text-emerald-800">{al.recommendation}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Cart Items */}
          <div className="flex-1 overflow-y-auto">
            {cartItems.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center text-slate-400">
                <ShoppingCart size={44} className="mb-3 text-slate-200" />
                <p className="font-medium text-slate-600">Cart is empty</p>
                <p className="mt-1 text-xs">Scan a barcode or click any medicine card to add items.</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2 text-xs">
                  <Link
                    to="/prescriptions"
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 font-medium text-emerald-700 hover:bg-emerald-100"
                  >
                    Load from Prescriptions
                  </Link>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {cartItems.map((item) => (
                  <div key={item.id} className="px-4 py-3 hover:bg-slate-50/70">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <h4 className="truncate text-sm font-semibold text-slate-900">{item.medicine_name}</h4>
                          {item.vat_rate === 0 && (
                            <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">
                              Exempt
                            </span>
                          )}
                        </div>
                        <p className="truncate text-[11px] text-slate-500">
                          {item.strength} {item.dosage_form} &bull; {formatKSh(item.unit_price)} each
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => updateQuantity(item.id, 0)}
                        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-500"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <div className="flex items-center rounded-lg border border-slate-200 bg-white">
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          className="rounded-l-lg p-1.5 text-slate-600 hover:bg-slate-100"
                        >
                          <Minus size={13} />
                        </button>
                        <span className="min-w-[36px] px-2 text-center text-sm font-semibold text-slate-900">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          disabled={item.quantity >= item.max_quantity}
                          className="rounded-r-lg p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                        >
                          <Plus size={13} />
                        </button>
                      </div>
                      <span className="text-sm font-bold text-slate-900">{formatKSh(item.subtotal)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Customer & Prescription Selectors */}
          <div className="space-y-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="grid grid-cols-2 gap-2">
              <div className="relative">
                <User size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={customer ? customer.name : customerSearch}
                  onChange={(e) => {
                    setCustomer(null)
                    handleCustomerSearch(e.target.value)
                  }}
                  onFocus={() => customerSearch.length >= 2 && setShowCustomerDropdown(true)}
                  onBlur={() => setTimeout(() => setShowCustomerDropdown(false), 180)}
                  placeholder="Patient / Customer"
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-6 text-xs outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                />
                {customer && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomer(null)
                      setCustomerSearch('')
                    }}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X size={13} />
                  </button>
                )}
                {showCustomerDropdown && customerResults.length > 0 && (
                  <div className="absolute bottom-full left-0 z-30 mb-1 max-h-44 w-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                    {customerResults.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setCustomer(c)
                          setCustomerSearch('')
                          setShowCustomerDropdown(false)
                        }}
                        className="w-full border-b border-slate-50 px-3 py-2 text-left text-xs hover:bg-emerald-50"
                      >
                        <div className="font-semibold text-slate-900">{c.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {c.phone}
                          {(c.has_allergy_alert ?? isMeaningfulAllergy(c.allergies)) && (
                            <span className="ml-1.5 font-semibold text-red-600">Allergy!</span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="relative">
                <FileText size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={prescription ? `Rx #${prescription.id}` : prescriptionSearch}
                  onChange={(e) => {
                    setPrescription(null)
                    handlePrescriptionSearch(e.target.value)
                  }}
                  onFocus={() => prescriptionSearch.length >= 1 && setShowPrescriptionDropdown(true)}
                  onBlur={() => setTimeout(() => setShowPrescriptionDropdown(false), 180)}
                  placeholder="Link Rx #"
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-6 text-xs outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                />
                {prescription && (
                  <button
                    type="button"
                    onClick={() => {
                      setPrescription(null)
                      setPrescriptionSearch('')
                    }}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X size={13} />
                  </button>
                )}
                {showPrescriptionDropdown && prescriptionResults.length > 0 && (
                  <div className="absolute bottom-full right-0 z-30 mb-1 max-h-44 w-64 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                    {prescriptionResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setPrescription(p)
                          setPrescriptionSearch('')
                          setShowPrescriptionDropdown(false)
                        }}
                        className="w-full border-b border-slate-50 px-3 py-2 text-left text-xs hover:bg-emerald-50"
                      >
                        <div className="font-semibold text-slate-900">
                          Rx #{p.id} &bull; {p.doctor_name}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {p.customer_name || 'Walk-in'} &bull; {p.status}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Totals & Payment */}
          {cartItems.length > 0 && (
            <div className="space-y-3 border-t border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="flex flex-1">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={discount || ''}
                    onChange={(e) => setDiscount(Number(e.target.value) || 0)}
                    placeholder="Discount"
                    className="w-full rounded-l-lg border border-r-0 border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-emerald-500"
                  />
                  <select
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value as 'amount' | 'percent')}
                    className="rounded-r-lg border border-slate-300 bg-slate-50 px-2 py-1.5 text-xs font-medium outline-none"
                  >
                    <option value="amount">KSh</option>
                    <option value="percent">%</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={openCounselingSlip}
                  className="flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Sparkles size={13} />
                  Counseling
                </button>
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatKSh(subtotal)}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Discount</span>
                    <span>-{formatKSh(discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>VAT (per item)</span>
                  <span>{formatKSh(vat)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1.5 text-base font-bold text-slate-900">
                  <span>Total</span>
                  <span className="text-emerald-700">{formatKSh(total)}</span>
                </div>
              </div>

              <div className="grid grid-cols-5 gap-1">
                {(
                  [
                    { key: 'cash', label: 'Cash', icon: Banknote },
                    { key: 'mpesa', label: 'M-Pesa', icon: Smartphone },
                    { key: 'card', label: 'Card', icon: CreditCard },
                    { key: 'insurance', label: 'Insure', icon: FileText },
                    { key: 'credit', label: 'Credit', icon: Clock },
                  ] as const
                ).map(({ key, label, icon: Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPaymentMethod(key)}
                    disabled={retailBlocking||!(key==='cash'||(retailAvailable&&['mpesa','card'].includes(key)))}
                    title={key==='cash'?'Physical cash':retailAvailable&&['mpesa','card'].includes(key)?'Secure merchant checkout':'Not connected; no payment confirmation is simulated'}
                    className={`flex flex-col items-center gap-0.5 rounded-lg border p-1.5 text-[11px] font-medium transition disabled:opacity-45 disabled:cursor-not-allowed ${
                      paymentMethod === key
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Icon size={15} />
                    {label}
                  </button>
                ))}
              </div>

              {(paymentMethod === 'cash' || paymentMethod === 'credit') && (
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
                      KSh
                    </span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={amountPaid}
                      onChange={(e) => {setAmountPaid(e.target.value);setCashReceived(false)}}
                      className="w-full rounded-lg border border-slate-300 py-2 pl-11 pr-3 text-base font-bold outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                  {paymentMethod === 'cash' && change > 0 && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-right">
                      <p className="text-[10px] font-semibold uppercase text-emerald-700">Change</p>
                      <p className="text-sm font-bold text-emerald-800">{formatKSh(change)}</p>
                    </div>
                  )}
                </div>
              )}

              <p className="text-xs text-slate-600">{retailAvailable?'Use the merchant checkout panel for M-Pesa or card.':'M-Pesa and card are not connected.'} Insurance and credit are not enabled. No payment confirmation is simulated.</p>
              {paymentMethod==='cash'&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cashReceived} onChange={e=>setCashReceived(e.target.checked)} /> Physical cash has been received.</label>}
              {pendingRef && <div className="rounded border border-amber-300 p-2 text-xs text-amber-900"><p>Unresolved receipt: {pendingRef}. Do not create a second sale.</p><button type="button" disabled={processing} onClick={checkPreviousSale} className="mt-2 underline">Check existing receipt</button></div>}
              <button
                type="button"
                onClick={completeSale}
                disabled={processing || retailBlocking || paymentMethod!=='cash' || cartItems.length === 0 || !cashReceived}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-base font-bold text-white shadow-md shadow-emerald-600/20 transition hover:bg-emerald-700 active:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {processing ? (
                  <>
                    <Loader2 size={18} className="animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <CheckCircle size={19} />
                    Complete Sale &bull; {formatKSh(total)} (F8)
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Sale Success Modal */}
      {showSaleModal && saleResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs print:hidden">
          <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="bg-emerald-700 px-6 py-6 text-center text-white">
              <CheckCircle size={52} className="mx-auto mb-2 text-emerald-200" />
              <h2 className="text-xl font-bold">Sale Complete</h2>
              <p className="mt-0.5 font-mono text-sm text-emerald-100">{saleResult.invoice_number}</p>
            </div>
            <div className="space-y-4 p-5">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-slate-500">Payment</span>
                  <p className="font-semibold capitalize text-slate-900">
                    {saleResult.payment_method}
                    {saleResult.payment_reference ? ` • ${saleResult.payment_reference}` : ''}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Items Sold</span>
                  <p className="font-semibold text-slate-900">{saleResult.items.length} line(s)</p>
                </div>
                <div>
                  <span className="text-slate-500">Subtotal / Discount</span>
                  <p className="font-medium text-slate-800">
                    {formatKSh(saleResult.subtotal)}
                    {saleResult.discount_amount > 0 ? ` / -${formatKSh(saleResult.discount_amount)}` : ''}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">VAT</span>
                  <p className="font-medium text-slate-800">{formatKSh(saleResult.vat_amount)}</p>
                </div>
                <div>
                  <span className="text-slate-500">Total</span>
                  <p className="text-lg font-bold text-emerald-700">{formatKSh(saleResult.total)}</p>
                </div>
                <div>
                  <span className="text-slate-500">Tendered</span>
                  <p className="text-sm font-semibold text-slate-900">{formatKSh(saleResult.amount_paid)}</p>
                </div>
              </div>
              {saleResult.change_amount > 0 && (
                <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5">
                  <span className="text-sm font-medium text-emerald-800">Change Due</span>
                  <span className="text-lg font-bold text-emerald-800">{formatKSh(saleResult.change_amount)}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => triggerPrint('receipt')}
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  <Printer size={16} />
                  Print 80mm
                </button>
                <button
                  type="button"
                  onClick={copyReceiptText}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <Copy size={16} />
                  Copy Text
                </button>
              </div>
              <button
                type="button"
                onClick={openCounselingSlip}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Sparkles size={14} />
                Generate Patient Counseling Slip
              </button>
              <button
                type="button"
                onClick={() => setShowSaleModal(false)}
                className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                New Sale
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Counseling Slip Modal */}
      {counselingOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs print:hidden">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <Sparkles size={18} className="text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900">Patient Counseling Slip</h3>
              </div>
              <button
                type="button"
                onClick={() => setCounselingOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-5">
              {counselingLoading ? (
                <div className="flex flex-col items-center gap-2 py-10 text-sm text-slate-500">
                  <Loader2 size={24} className="animate-spin text-emerald-600" />
                  Generating patient counseling instructions...
                </div>
              ) : counselingError ? (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                  {counselingError}
                </div>
              ) : (
                <div className="whitespace-pre-wrap rounded-xl bg-slate-50 p-4 text-sm leading-relaxed text-slate-800">
                  {counselingText}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setCounselingOpen(false)}
                className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200"
              >
                Close
              </button>
              {counselingText && (
                <button
                  type="button"
                  onClick={() => triggerPrint('counseling')}
                  className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  <Printer size={15} />
                  Print Slip
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Open / Close Shift Modal */}
      {shiftModalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs print:hidden">
          <form onSubmit={submitShiftModal} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-slate-900">
              {shiftModalMode === 'open' ? 'Open Cashier Shift' : 'Close Cashier Shift'}
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              {shiftModalMode === 'open'
                ? 'Enter the opening cash float in the drawer.'
                : 'Enter the total counted closing cash in the drawer.'}
            </p>
            <div className="mt-4">
              <label className="mb-1 block text-xs font-semibold text-slate-700">Amount (KSh)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                autoFocus
                value={shiftAmountInput}
                onChange={(e) => setShiftAmountInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base font-bold outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                required
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShiftModalMode(null)}
                className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={shiftSubmitting}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {shiftSubmitting ? 'Saving...' : shiftModalMode === 'open' ? 'Open Shift' : 'Close Shift'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Safe Printable 80mm Thermal Receipt / Counseling Slip */}
      <div className="hidden print:block print:w-[80mm] print:p-2 print:font-mono print:text-[11px] print:text-black">
        {printMode === 'receipt' && saleResult && (
          <div>
            <div className="border-b border-dashed border-black pb-2 text-center">
              <p className="text-sm font-bold">HAUZRAL PHARMACY</p>
              <p>Kenyatta Avenue, Nairobi</p>
              <p>PPB Reg: PPB/RET/2026/04918</p>
            </div>
            <div className="border-b border-dashed border-black py-2">
              <p>Invoice: {saleResult.invoice_number}</p>
              <p>Date: {new Date(saleResult.created_at).toLocaleString('en-KE')}</p>
              <p>Cashier: {user?.full_name || user?.username}</p>
              {saleResult.customer_name && <p>Patient: {saleResult.customer_name}</p>}
            </div>
            <div className="space-y-1 border-b border-dashed border-black py-2">
              {saleResult.items.map((it, idx) => (
                <div key={idx}>
                  <p className="font-semibold">
                    {it.medicine_name} {it.strength || ''} {it.vat_rate === 0 ? '[EX]' : ''}
                  </p>
                  <div className="flex justify-between">
                    <span>
                      {it.quantity} x {it.unit_price.toFixed(2)}
                    </span>
                    <span>{it.subtotal.toFixed(2)}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="space-y-0.5 border-b border-dashed border-black py-2">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>{saleResult.subtotal.toFixed(2)}</span>
              </div>
              {saleResult.discount_amount > 0 && (
                <div className="flex justify-between">
                  <span>Discount</span>
                  <span>-{saleResult.discount_amount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>VAT</span>
                <span>{saleResult.vat_amount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between pt-1 text-xs font-bold">
                <span>TOTAL (KSh)</span>
                <span>{saleResult.total.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Paid ({saleResult.payment_method.toUpperCase()})</span>
                <span>{saleResult.amount_paid.toFixed(2)}</span>
              </div>
              {saleResult.change_amount > 0 && (
                <div className="flex justify-between">
                  <span>Change</span>
                  <span>{saleResult.change_amount.toFixed(2)}</span>
                </div>
              )}
            </div>
            <p className="pt-2 text-center">Thank you for choosing Hauzral Pharmacy! [EX] = VAT Exempt</p>
          </div>
        )}
        {printMode === 'counseling' && counselingText && (
          <div>
            <div className="border-b border-dashed border-black pb-2 text-center">
              <p className="text-sm font-bold">HAUZRAL PHARMACY</p>
              <p>Patient Counseling Slip</p>
              <p>Patient: {saleResult?.customer_name || customer?.name || 'Patient'}</p>
            </div>
            <div className="whitespace-pre-wrap py-2 leading-relaxed">{counselingText}</div>
          </div>
        )}
      </div>

      {isLocked && <StationLockScreen />}
    </div>
  )
}
