import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Search, ShoppingCart, Plus, Minus, Trash2, X, CreditCard, Smartphone,
  Banknote, FileText, User, Printer, CheckCircle, AlertTriangle,
  Package, Clock, Receipt, RotateCcw, Pill, Menu, Bell, Lock,
  ShieldAlert, ShieldCheck, Loader2, ChevronDown, ChevronUp, Sparkles, Copy,
  ScanBarcode,
} from 'lucide-react';
import { get, post } from '../utils/api';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
import { Medicine } from '../types';
import toast from 'react-hot-toast';

interface CartItem {
  id: string;
  medicine_id: number;
  batch_id: number;
  batch_number: string;
  medicine_name: string;
  generic_name: string;
  strength: string;
  dosage_form: string;
  quantity: number;
  unit_price: number;
  vat_rate: number;
  subtotal: number;
  max_quantity: number;
}

interface HeldSale {
  id: string;
  created_at: string;
  customer_name?: string;
  items: CartItem[];
}

interface Category {
  id: number;
  name: string;
}

interface Customer {
  id: number;
  name: string;
  phone: string;
  email?: string;
  allergies?: string;
}

interface Prescription {
  id: number;
  doctor_name: string;
  patient_name: string;
  date: string;
  medicines?: any[];
}

interface InteractionAlert {
  severity: 'severe' | 'moderate' | 'minor';
  drugs: string[];
  description: string;
  recommendation: string;
}

interface InteractionResult {
  has_interactions: boolean;
  summary?: string;
  alerts: InteractionAlert[];
  source?: string;
}

interface SaleResult {
  id: number;
  invoice_number: string;
  payment_reference?: string;
  cashier_name?: string;
  subtotal: number;
  discount_amount: number;
  vat_amount: number;
  taxable_amount: number;
  exempt_amount: number;
  total: number;
  amount_paid: number;
  change_amount: number;
  payment_method: string;
  items: CartItem[];
  created_at: string;
  customer_name?: string;
}

type PaymentMethod = 'cash' | 'mpesa' | 'card' | 'insurance' | 'credit';

const HELD_SALES_KEY = 'hauzral_held_sales';
const MPESA_UNAVAILABLE = 'Retail M-Pesa is currently unavailable. No STK/OTP prompt is sent and no payment is confirmed. No M-Pesa sale is recorded. The separate software-license test checkout is not for retail sales.';

function loadHeldSales(): HeldSale[] {
  try {
    const raw = localStorage.getItem(HELD_SALES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((h) => h && Array.isArray(h.items) && h.items.length > 0);
  } catch {
    return [];
  }
}

function getEffectiveVatRate(med: Partial<Medicine>): number {
  if (med.vat_rate === 0 || med.vat_rate === '0' as any) return 0;
  const parsed = Number(med.vat_rate);
  if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  return 16;
}

const POS: React.FC = () => {
  const { user, unreadCount, lockStation } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const handledDeepLinkRef = useRef(false);

  // Navigation drawer & live alert summary
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [lowStockBadge, setLowStockBadge] = useState(0);

  // Product search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Medicine[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out'>('all');

  // Cart & persistent held sales state
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [holdedSales, setHoldedSales] = useState<HeldSale[]>(() => loadHeldSales());
  const [showHeldMenu, setShowHeldMenu] = useState(false);

  // AI Drug Interaction state
  const [interactionResult, setInteractionResult] = useState<InteractionResult | null>(null);
  const [interactionLoading, setInteractionLoading] = useState(false);
  const [interactionsExpanded, setInteractionsExpanded] = useState(true);
  const [interactionsDismissedKey, setInteractionsDismissedKey] = useState('');

  // Customer & Prescription state
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);

  const [prescription, setPrescription] = useState<Prescription | null>(null);
  const [prescriptionSearch, setPrescriptionSearch] = useState('');
  const [prescriptionResults, setPrescriptionResults] = useState<Prescription[]>([]);
  const [showPrescriptionDropdown, setShowPrescriptionDropdown] = useState(false);

  // Payment state
  const [discount, setDiscount] = useState(0);
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [amountPaid, setAmountPaid] = useState('');
  const [processing, setProcessing] = useState(false);

  // Sale result modal & counseling slip
  const [saleResult, setSaleResult] = useState<SaleResult | null>(null);
  const [showSaleModal, setShowSaleModal] = useState(false);
  const [counselingSlip, setCounselingSlip] = useState<string | null>(null);
  const [counselingLoading, setCounselingLoading] = useState(false);

  // Refs
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const interactionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Persist held sales to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(HELD_SALES_KEY, JSON.stringify(holdedSales));
    } catch {
      // ignore storage quota errors
    }
  }, [holdedSales]);

  // Fetch low stock count for header badge
  useEffect(() => {
    const fetchLowStock = async () => {
      try {
        const res = await get<any>('/inventory/summary');
        if (res && typeof res.low_stock_count === 'number') {
          setLowStockBadge(res.low_stock_count);
        }
      } catch {
        // silent
      }
    };
    fetchLowStock();
    const timer = setInterval(fetchLowStock, 30000);
    return () => clearInterval(timer);
  }, []);

  // Load customer or prescription passed via ?customer= or ?rx=
  useEffect(() => {
    if (handledDeepLinkRef.current) return;
    const rxId = searchParams.get('rx');
    const customerId = searchParams.get('customer');
    if (!rxId && !customerId) return;
    handledDeepLinkRef.current = true;

    const loadDeepLink = async () => {
      if (rxId) {
        try {
          const rx = await get<any>(`/prescriptions/${encodeURIComponent(rxId)}`);
          if (rx && rx.id) {
            setPrescription({
              id: rx.id,
              doctor_name: rx.doctor_name || '',
              patient_name: rx.customer_name || 'Walk-in',
              date: rx.prescription_date || rx.created_at || '',
              medicines: rx.items || [],
            });
            if (rx.customer_id) {
              setCustomer({
                id: rx.customer_id,
                name: rx.customer_name || 'Linked Patient',
                phone: rx.customer_phone || '',
                allergies: rx.customer_allergies || '',
              });
            }
            const items = Array.isArray(rx.items) ? rx.items : [];
            const nextCart: CartItem[] = [];
            let skipped = 0;
            for (const it of items) {
              const remaining = Math.max(
                0,
                Number(it.quantity_prescribed || 1) - Number(it.quantity_dispensed || 0)
              );
              const qtyNeeded = remaining > 0 ? remaining : Math.max(1, Number(it.quantity_prescribed || 1));
              const stock = Number(it.total_stock ?? 0);
              if (stock <= 0) {
                skipped += 1;
                continue;
              }
              const qty = Math.min(qtyNeeded, stock);
              const price = Number(it.unit_price ?? 0);
              const vat = it.vat_rate === 0 || it.vat_rate === '0' ? 0 : Number.isFinite(Number(it.vat_rate)) ? Number(it.vat_rate) : 16;
              nextCart.push({
                id: `cart-${it.medicine_id}-${Date.now()}-${nextCart.length}`,
                medicine_id: it.medicine_id,
                batch_id: 0,
                batch_number: 'FEFO',
                medicine_name: it.brand_name || `Medicine #${it.medicine_id}`,
                generic_name: it.generic_name || '',
                strength: it.strength || '',
                dosage_form: it.dosage_form || '',
                quantity: qty,
                unit_price: price,
                vat_rate: vat,
                subtotal: qty * price,
                max_quantity: stock,
              });
            }
            if (nextCart.length > 0) {
              setCartItems(nextCart);
              toast.success(
                skipped > 0
                  ? `Loaded Rx #${rx.id} (${nextCart.length} added, ${skipped} out of stock)`
                  : `Loaded Rx #${rx.id} into cart`
              );
            } else {
              toast.error(`Rx #${rx.id} attached, but items are currently out of stock`);
            }
          }
        } catch {
          toast.error('Could not load linked prescription');
        }
      } else if (customerId) {
        try {
          const c = await get<Customer>(`/customers/${encodeURIComponent(customerId)}`);
          if (c && c.id) {
            setCustomer({
              id: c.id,
              name: c.name,
              phone: c.phone || '',
              email: c.email || '',
              allergies: c.allergies || '',
            });
            toast.success(`Attached customer: ${c.name}`);
          }
        } catch {
          toast.error('Could not load linked customer');
        }
      }
      setSearchParams({}, { replace: true });
    };

    loadDeepLink();
  }, [searchParams, setSearchParams]);

  // Fetch categories
  useEffect(() => {
    const fetchCategories = async () => {
      try {
        const res = await get<Category[]>('/medicines/categories');
        setCategories(Array.isArray(res) ? res : (res as any).data || []);
      } catch {
        // silent
      }
    };
    fetchCategories();
  }, []);

  // Keyboard shortcuts: F2 focuses barcode/search, Escape clears popovers
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape') {
        setShowHeldMenu(false);
        setShowCustomerDropdown(false);
        setShowPrescriptionDropdown(false);
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Search helper
  const fetchMedicinesList = useCallback(async (query: string, categoryId: string) => {
    setSearchLoading(true);
    try {
      let url = `/medicines?limit=${query ? 25 : 50}`;
      if (categoryId) {
        url += `&category_id=${encodeURIComponent(categoryId)}`;
      }
      if (query.trim()) {
        url += `&search=${encodeURIComponent(query.trim())}`;
      }
      const res = await get<any>(url);
      const list = Array.isArray(res) ? res : res?.medicines || [];
      setSearchResults(list);
      return list as Medicine[];
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load medicines');
      return [] as Medicine[];
    } finally {
      setSearchLoading(false);
    }
  }, []);

  // Debounced search on typing
  const handleSearch = useCallback(
    (query: string) => {
      setSearchQuery(query);
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
      searchTimeoutRef.current = setTimeout(() => {
        fetchMedicinesList(query, selectedCategory);
      }, 250);
    },
    [selectedCategory, fetchMedicinesList]
  );

  // Refetch when category changes
  useEffect(() => {
    fetchMedicinesList(searchQuery, selectedCategory);
  }, [selectedCategory, fetchMedicinesList]);

  // Add to cart
  const addToCart = useCallback(
    (medicine: Medicine) => {
      const stock = medicine.total_stock ?? 0;
      if (stock <= 0) {
        toast.error(`${medicine.brand_name || medicine.name} is out of stock`);
        return;
      }

      const medVatRate = getEffectiveVatRate(medicine);
      const displayName = medicine.brand_name || medicine.name;

      setCartItems((items) => {
        const existingItem = items.find((item) => item.medicine_id === medicine.id);
        if (existingItem) {
          if (existingItem.quantity >= existingItem.max_quantity) {
            toast.error('Maximum available stock reached');
            return items;
          }
          toast.success(`+1 ${displayName}`);
          return items.map((item) =>
            item.medicine_id === medicine.id
              ? {
                  ...item,
                  quantity: item.quantity + 1,
                  subtotal: (item.quantity + 1) * item.unit_price,
                }
              : item
          );
        }

        const price = Number(medicine.unit_price ?? medicine.default_selling_price ?? 0);
        const cartItem: CartItem = {
          id: `cart-${medicine.id}-${Date.now()}`,
          medicine_id: medicine.id,
          batch_id: (medicine as any).batches?.[0]?.id || 0,
          batch_number: (medicine as any).batches?.[0]?.batch_number || 'FEFO',
          medicine_name: displayName,
          generic_name: medicine.generic_name || '',
          strength: medicine.strength || '',
          dosage_form: medicine.dosage_form || '',
          quantity: 1,
          unit_price: price,
          vat_rate: medVatRate,
          subtotal: price,
          max_quantity: stock,
        };
        toast.success(`Added ${displayName}`);
        return [...items, cartItem];
      });
    },
    []
  );

  // Barcode Enter-to-add support
  const handleSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const term = searchQuery.trim();
    if (!term) return;

    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    const list = await fetchMedicinesList(term, '');
    const lower = term.toLowerCase();
    const exactBarcode = list.find(
      (m) => m.barcode && m.barcode.trim().toLowerCase() === lower
    );
    const exactName = list.find(
      (m) =>
        (m.brand_name && m.brand_name.trim().toLowerCase() === lower) ||
        (m.name && m.name.trim().toLowerCase() === lower)
    );

    const match = exactBarcode || exactName || (list.length === 1 ? list[0] : null);
    if (match) {
      addToCart(match);
      setSearchQuery('');
      fetchMedicinesList('', selectedCategory);
    } else if (list.length === 0) {
      toast.error(`No medicine found for "${term}"`);
    }
  };

  // Auto-check drug interactions whenever 2+ unique medicines are in the cart
  const cartDrugKey = [...new Set(cartItems.map((i) => i.generic_name || i.medicine_name))]
    .sort()
    .join('|');

  useEffect(() => {
    if (interactionTimeoutRef.current) {
      clearTimeout(interactionTimeoutRef.current);
    }

    if (cartItems.length < 2) {
      setInteractionResult(null);
      setInteractionLoading(false);
      return;
    }

    const medNames = [...new Set(cartItems.map((i) => `${i.medicine_name} ${i.generic_name ? `(${i.generic_name})` : ''}`.trim()))];
    if (medNames.length < 2) {
      setInteractionResult(null);
      return;
    }

    setInteractionLoading(true);
    interactionTimeoutRef.current = setTimeout(async () => {
      try {
        const res = await post<InteractionResult>('/ai/interactions', {
          medicines: cartItems.map((i) => ({
            brand_name: i.medicine_name,
            generic_name: i.generic_name,
          })),
        });
        setInteractionResult({
          has_interactions: Boolean(res?.has_interactions),
          summary: res?.summary,
          alerts: Array.isArray(res?.alerts) ? res.alerts : [],
          source: res?.source,
        });
        if (res?.has_interactions) {
          setInteractionsExpanded(true);
        }
      } catch {
        setInteractionResult(null);
      } finally {
        setInteractionLoading(false);
      }
    }, 550);

    return () => {
      if (interactionTimeoutRef.current) {
        clearTimeout(interactionTimeoutRef.current);
      }
    };
  }, [cartDrugKey]);

  // Customer search
  const handleCustomerSearch = async (query: string) => {
    setCustomerSearch(query);
    if (query.length < 2) {
      setCustomerResults([]);
      return;
    }
    try {
      const res = await get<any>(`/customers?search=${encodeURIComponent(query)}`);
      setCustomerResults(Array.isArray(res) ? res : res?.customers || res?.data || []);
      setShowCustomerDropdown(true);
    } catch {
      // silent
    }
  };

  // Prescription search
  const handlePrescriptionSearch = async (query: string) => {
    setPrescriptionSearch(query);
    if (query.length < 2) {
      setPrescriptionResults([]);
      return;
    }
    try {
      const res = await get<any>(`/prescriptions?search=${encodeURIComponent(query)}`);
      const list = Array.isArray(res) ? res : res?.prescriptions || res?.data || [];
      setPrescriptionResults(
        list.map((p: any) => ({
          ...p,
          patient_name: p.patient_name || p.customer_name || 'Walk-in',
          date: p.date || p.prescription_date || p.created_at,
        }))
      );
      setShowPrescriptionDropdown(true);
    } catch {
      // silent
    }
  };

  // Update quantity
  const updateQuantity = (itemId: string, newQty: number) => {
    if (newQty <= 0) {
      removeFromCart(itemId);
      return;
    }
    setCartItems((items) =>
      items.map((item) => {
        if (item.id === itemId) {
          if (newQty > item.max_quantity) {
            toast.error('Cannot exceed available stock');
            return item;
          }
          return { ...item, quantity: newQty, subtotal: newQty * item.unit_price };
        }
        return item;
      })
    );
  };

  const removeFromCart = (itemId: string) => {
    setCartItems((items) => items.filter((item) => item.id !== itemId));
  };

  const clearCart = () => {
    setCartItems([]);
    setCustomer(null);
    setCustomerSearch('');
    setPrescription(null);
    setPrescriptionSearch('');
    setDiscount(0);
    setAmountPaid('');
    setPaymentMethod('cash');
    setInteractionResult(null);
    setInteractionsDismissedKey('');
  };

  // Persistent Held Sales
  const holdSale = () => {
    if (cartItems.length === 0) {
      toast.error('Cart is empty');
      return;
    }
    const newHeld: HeldSale = {
      id: `HOLD-${Date.now()}`,
      created_at: new Date().toISOString(),
      customer_name: customer?.name,
      items: cartItems,
    };
    setHoldedSales((prev) => [newHeld, ...prev]);
    clearCart();
    toast.success('Sale held & saved');
  };

  const recallHeldSale = (heldId: string) => {
    const held = holdedSales.find((h) => h.id === heldId);
    if (!held) return;
    if (cartItems.length > 0) {
      toast.error('Clear or hold the current cart first');
      return;
    }
    setCartItems(held.items);
    setHoldedSales((prev) => prev.filter((h) => h.id !== heldId));
    setShowHeldMenu(false);
    toast.success('Held sale recalled');
  };

  const deleteHeldSale = (heldId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setHoldedSales((prev) => prev.filter((h) => h.id !== heldId));
    toast.success('Held sale discarded');
  };

  // Per-item VAT calculations (mirrors server/routes/pos.js exactly)
  const subtotal = Math.round(cartItems.reduce((sum, item) => sum + item.subtotal, 0) * 100) / 100;

  const discountAmount =
    Math.round(
      (discountType === 'percent'
        ? subtotal * (Math.min(Math.max(0, discount), 100) / 100)
        : Math.min(Math.max(0, discount), subtotal)) * 100
    ) / 100;

  const discountRatio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;

  let vat = 0;
  let taxableAmount = 0;
  let exemptAmount = 0;
  for (const item of cartItems) {
    const discountedLine = item.subtotal * discountRatio;
    if (item.vat_rate > 0) {
      taxableAmount += discountedLine;
      vat += discountedLine * (item.vat_rate / 100);
    } else {
      exemptAmount += discountedLine;
    }
  }
  vat = Math.round(vat * 100) / 100;
  taxableAmount = Math.round(taxableAmount * 100) / 100;
  exemptAmount = Math.round(exemptAmount * 100) / 100;
  const total = Math.round((subtotal - discountAmount + vat) * 100) / 100;

  const amountPaidNum = parseFloat(amountPaid) || 0;
  const change = amountPaidNum > total ? Math.round((amountPaidNum - total) * 100) / 100 : 0;

  useEffect(() => {
    if (total > 0 && paymentMethod === 'cash') {
      setAmountPaid(total.toFixed(2));
    }
  }, [total, paymentMethod]);

  // Complete sale (stores authoritative server totals so clearing cart never zeros the receipt)
  const completeSale = async () => {
    if (paymentMethod === 'mpesa') {
      toast.error(MPESA_UNAVAILABLE);
      return;
    }
    if (cartItems.length === 0) {
      toast.error('Cart is empty');
      return;
    }
    if (paymentMethod === 'cash' && amountPaidNum + 0.01 < total) {
      toast.error('Amount paid is less than total due');
      return;
    }

    const snapshotItems = [...cartItems];
    const snapshotCustomerName = customer?.name;

    setProcessing(true);
    try {
      const payload = {
        items: cartItems.map((item) => ({
          medicine_id: item.medicine_id,
          batch_id: item.batch_id || undefined,
          quantity: item.quantity,
        })),
        customer_id: customer?.id || undefined,
        prescription_id: prescription?.id || undefined,
        payment_method: paymentMethod,
        discount_amount: discountAmount,
        amount_paid: paymentMethod === 'cash' ? (amountPaidNum || total) : total,
      };

      const res = await post<any>('/pos/sale', payload);
      const serverSubtotal = Number(res?.subtotal ?? subtotal);
      const serverDiscount = Number(res?.discount_amount ?? discountAmount);
      const serverVat = Number(res?.vat_amount ?? vat);
      const serverTotal = Number(res?.total_amount ?? res?.total ?? total);
      const serverPaid = Number(res?.amount_paid ?? (amountPaidNum || serverTotal));
      const serverChange = Number(res?.change_amount ?? Math.max(0, serverPaid - serverTotal));

      setSaleResult({
        id: res?.id || 0,
        invoice_number: res?.invoice_number || `INV-${Date.now()}`,
        payment_reference: res?.payment_reference,
        cashier_name: res?.cashier_name || user?.full_name || user?.username || 'Staff',
        subtotal: serverSubtotal,
        discount_amount: serverDiscount,
        vat_amount: serverVat,
        taxable_amount: Number(res?.taxable_amount ?? taxableAmount),
        exempt_amount: Number(res?.exempt_amount ?? exemptAmount),
        total: serverTotal,
        amount_paid: serverPaid,
        change_amount: serverChange,
        payment_method: res?.payment_method || paymentMethod,
        items: snapshotItems,
        created_at: res?.created_at || new Date().toISOString(),
        customer_name: snapshotCustomerName,
      });

      setCounselingSlip(null);
      setShowSaleModal(true);
      clearCart();
      fetchMedicinesList(searchQuery, selectedCategory);
      toast.success('Sale completed successfully!');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to process sale');
    } finally {
      setProcessing(false);
    }
  };

  // Generate Patient Counseling Slip via AI endpoint
  const generateCounselingSlip = async () => {
    if (!saleResult || saleResult.items.length === 0) return;
    setCounselingLoading(true);
    try {
      const medsSummary = saleResult.items
        .map((it) => `${it.medicine_name}${it.strength ? ` ${it.strength}` : ''} (x${it.quantity})`)
        .join(', ');
      const res = await post<{ counseling: string }>('/ai/counseling', {
        medicine_name: medsSummary,
        dosage: 'as directed on prescription/label',
        patient_name: saleResult.customer_name || 'Patient',
      });
      setCounselingSlip(res?.counseling || null);
      toast.success('Patient counseling slip ready');
    } catch (err: any) {
      toast.error(err?.message || 'Could not generate counseling slip');
    } finally {
      setCounselingLoading(false);
    }
  };

  const printReceipt = () => {
    if (!saleResult) return;
    try {
      window.print();
    } catch {
      toast.error('Print preview unavailable in this browser');
    }
  };

  const copyReceiptText = () => {
    if (!saleResult) return;
    const lines = [
      '==================================',
      'HAUZRAL PHARMACY & HEALTHCARE POS',
      'Kenyatta Avenue, Nairobi',
      'PPB Reg Lic: PPB/RET/2026/04918',
      '==================================',
      `Invoice #: ${saleResult.invoice_number}`,
      saleResult.payment_reference ? `Ref: ${saleResult.payment_reference}` : '',
      `Date: ${new Date(saleResult.created_at).toLocaleString('en-KE')}`,
      `Cashier: ${saleResult.cashier_name || user?.full_name || 'Staff'}`,
      saleResult.customer_name ? `Customer: ${saleResult.customer_name}` : '',
      '----------------------------------',
      ...saleResult.items.map(
        (it) =>
          `${it.medicine_name}${it.strength ? ` ${it.strength}` : ''} x${it.quantity} @ KSh ${it.unit_price.toFixed(2)} = KSh ${it.subtotal.toFixed(2)}${it.vat_rate === 0 ? ' (Exempt)' : ''}`
      ),
      '----------------------------------',
      `Subtotal: KSh ${saleResult.subtotal.toFixed(2)}`,
      saleResult.discount_amount > 0 ? `Discount: -KSh ${saleResult.discount_amount.toFixed(2)}` : '',
      saleResult.exempt_amount > 0 ? `VAT Exempt: KSh ${saleResult.exempt_amount.toFixed(2)}` : '',
      `VAT: KSh ${saleResult.vat_amount.toFixed(2)}`,
      `TOTAL: KSh ${saleResult.total.toFixed(2)}`,
      `Payment: ${saleResult.payment_method.toUpperCase()}`,
      `Amount Tendered: KSh ${saleResult.amount_paid.toFixed(2)}`,
      saleResult.change_amount > 0 ? `Change: KSh ${saleResult.change_amount.toFixed(2)}` : '',
      counselingSlip ? `----------------------------------\nCOUNSELING NOTES:\n${counselingSlip}` : '',
      '==================================',
      'Thank you for visiting Hauzral Pharmacy!',
      'Wishing you a quick and full recovery.',
    ].filter(Boolean);

    navigator.clipboard.writeText(lines.join('\n'));
    toast.success('Thermal receipt text copied!');
  };

  const formatKSh = (amount: number) =>
    `KSh ${Number(amount).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const showInteractionBanner =
    Boolean(interactionResult?.has_interactions) &&
    interactionResult!.alerts.length > 0 &&
    interactionsDismissedKey !== cartDrugKey;

  const hasSevereInteraction =
    showInteractionBanner && interactionResult!.alerts.some((a) => a.severity === 'severe');

  return (
    <>
      <div className="h-screen flex bg-slate-100 overflow-hidden print:hidden">
        {/* Slide-over Navigation Sidebar Drawer */}
        {drawerOpen && (
          <div
            className="fixed inset-0 bg-black/50 z-30"
            onClick={() => setDrawerOpen(false)}
          />
        )}
        <div
          className={`fixed top-0 left-0 h-full z-40 transition-transform duration-200 ${
            drawerOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <Sidebar collapsed={false} onToggle={() => setDrawerOpen(false)} />
        </div>

        {/* ============ LEFT SIDE - Products ============ */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {/* Compact Emerald POS Header */}
          <header className="bg-emerald-900 text-white px-4 py-2.5 flex items-center justify-between gap-3 border-b border-emerald-800 shadow-sm">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                title="Open Menu"
                className="p-2 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-emerald-100 transition-colors"
              >
                <Menu size={18} />
              </button>
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-emerald-500 flex items-center justify-center flex-shrink-0">
                  <ShoppingCart size={16} className="text-white" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-sm sm:text-base font-bold leading-tight truncate">
                    Hauzral Point of Sale
                  </h1>
                  <p className="text-[11px] text-emerald-300 hidden sm:block truncate">
                    {user?.full_name} &bull; <span className="capitalize">{user?.role}</span>
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-shrink-0">
              <Link
                to="/inventory"
                title="Low Stock Alerts"
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  lowStockBadge > 0
                    ? 'bg-amber-400 text-emerald-950 hover:bg-amber-300'
                    : 'bg-emerald-800 text-emerald-100 hover:bg-emerald-700'
                }`}
              >
                <AlertTriangle size={14} />
                <span className="hidden md:inline">Stock Alerts</span>
                <span className="px-1.5 py-0.5 rounded-full bg-black/15 text-[10px] font-bold">
                  {lowStockBadge}
                </span>
              </Link>

              <Link
                to="/notifications"
                title="Notifications"
                className="relative p-2 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-emerald-100 transition-colors"
              >
                <Bell size={16} />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold">
                    {unreadCount}
                  </span>
                )}
              </Link>

              <button
                type="button"
                onClick={lockStation}
                title="Lock Station"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-emerald-100 text-xs font-semibold transition-colors"
              >
                <Lock size={14} />
                <span className="hidden sm:inline">Lock</span>
              </button>
            </div>
          </header>

          {/* Search & Barcode Input */}
          <div className="bg-white border-b border-slate-200 px-4 py-2.5">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => handleSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Scan barcode or search medicine name / generic (Enter to add, F2 to focus)..."
                className="w-full pl-10 pr-24 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm bg-slate-50 focus:bg-white transition-colors"
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
                {searchLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                ) : (
                  <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                    <ScanBarcode size={12} />
                    F2
                  </span>
                )}
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      fetchMedicinesList('', selectedCategory);
                      searchInputRef.current?.focus();
                    }}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Category & Stock Alert Filters */}
          <div className="bg-white border-b border-slate-200 px-4 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1.5 overflow-x-auto pb-0.5 max-w-2xl">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('')}
                  className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                    selectedCategory === ''
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700'
                  }`}
                >
                  All Categories
                </button>
                {categories.map((cat) => {
                  const catIdStr = String(cat.id);
                  return (
                    <button
                      type="button"
                      key={cat.id}
                      onClick={() => setSelectedCategory(catIdStr === selectedCategory ? '' : catIdStr)}
                      className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                        selectedCategory === catIdStr
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700'
                      }`}
                    >
                      {cat.name}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1 text-xs bg-slate-50 p-1 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setStockFilter('all')}
                  className={`px-2 py-1 rounded font-medium transition-all ${
                    stockFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-sm border border-slate-200 font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('low')}
                  className={`px-2 py-1 rounded font-medium flex items-center gap-1 transition-all ${
                    stockFilter === 'low'
                      ? 'bg-amber-500 text-white shadow-sm font-semibold'
                      : 'text-amber-700 hover:bg-amber-50'
                  }`}
                >
                  <AlertTriangle size={12} />
                  <span>Low</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('out')}
                  className={`px-2 py-1 rounded font-medium flex items-center gap-1 transition-all ${
                    stockFilter === 'out'
                      ? 'bg-red-600 text-white shadow-sm font-semibold'
                      : 'text-red-700 hover:bg-red-50'
                  }`}
                >
                  <span>Out</span>
                </button>
              </div>
            </div>
          </div>

          {/* Product Grid */}
          <div className="flex-1 overflow-y-auto p-4">
            {(() => {
              const displayedResults = searchResults.filter((med) => {
                const stock = med.total_stock ?? 0;
                const threshold = med.reorder_level ?? 10;
                if (stockFilter === 'low') return stock > 0 && stock <= threshold;
                if (stockFilter === 'out') return stock <= 0;
                return true;
              });

              const lowStockCount = searchResults.filter(
                (m) => (m.total_stock ?? 0) > 0 && (m.total_stock ?? 0) <= (m.reorder_level ?? 10)
              ).length;
              const outOfStockCount = searchResults.filter((m) => (m.total_stock ?? 0) <= 0).length;

              return (
                <>
                  {(lowStockCount > 0 || outOfStockCount > 0) && stockFilter === 'all' && (
                    <div className="mb-3 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg flex items-center justify-between text-xs text-amber-900">
                      <div className="flex items-center gap-2">
                        <AlertTriangle size={15} className="text-amber-600 flex-shrink-0" />
                        <span>
                          <strong>Inventory Notice:</strong>{' '}
                          {outOfStockCount > 0 ? `${outOfStockCount} depleted` : ''}
                          {outOfStockCount > 0 && lowStockCount > 0 ? ' & ' : ''}
                          {lowStockCount > 0 ? `${lowStockCount} running low` : ''}.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setStockFilter('low')}
                        className="text-amber-700 underline font-semibold hover:text-amber-900"
                      >
                        Filter Low Stock
                      </button>
                    </div>
                  )}

                  {displayedResults.length === 0 && !searchLoading ? (
                    <div className="flex flex-col items-center justify-center h-64 text-slate-500">
                      <Package size={48} className="mb-3 text-slate-300" />
                      <p className="text-base font-medium">No medicines match criteria</p>
                      <p className="text-sm text-slate-400">
                        {stockFilter !== 'all'
                          ? 'Try resetting the stock status filter.'
                          : 'Scan a barcode, search, or pick another category.'}
                      </p>
                      {stockFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setStockFilter('all')}
                          className="mt-3 px-3 py-1.5 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-semibold hover:bg-emerald-100"
                        >
                          Show All Medicines
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                      {displayedResults.map((medicine) => {
                        const stock = medicine.total_stock ?? 0;
                        const outOfStock = stock <= 0;
                        const lowStock = stock > 0 && stock <= (medicine.reorder_level ?? 10);
                        const medVat = getEffectiveVatRate(medicine);

                        return (
                          <div
                            key={medicine.id}
                            onClick={() => !outOfStock && addToCart(medicine)}
                            className={`bg-white rounded-xl border shadow-sm overflow-hidden transition-all hover:shadow-md relative flex flex-col ${
                              outOfStock
                                ? 'border-red-200 bg-red-50/20 opacity-80'
                                : lowStock
                                ? 'border-amber-300 hover:border-amber-400 cursor-pointer'
                                : 'border-slate-200 hover:border-emerald-400 cursor-pointer'
                            }`}
                          >
                            {outOfStock && (
                              <div className="bg-red-600 text-white text-[10px] font-bold text-center py-0.5 tracking-wider uppercase">
                                Out of Stock
                              </div>
                            )}
                            {!outOfStock && lowStock && (
                              <div className="bg-amber-500 text-white text-[10px] font-bold text-center py-0.5 tracking-wider uppercase flex items-center justify-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
                                Low Stock
                              </div>
                            )}

                            <div
                              className={`h-16 flex items-center justify-center relative ${
                                outOfStock
                                  ? 'bg-red-50'
                                  : lowStock
                                  ? 'bg-amber-50'
                                  : 'bg-gradient-to-br from-emerald-50 to-teal-50'
                              }`}
                            >
                              <Pill
                                size={24}
                                className={
                                  outOfStock ? 'text-red-300' : lowStock ? 'text-amber-400' : 'text-emerald-400'
                                }
                              />
                              {medVat === 0 && (
                                <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 text-[9px] font-bold rounded bg-slate-800 text-white">
                                  VAT 0%
                                </span>
                              )}
                            </div>

                            <div className="p-2.5 flex-1 flex flex-col">
                              <h3
                                className="text-xs font-semibold text-slate-900 truncate"
                                title={medicine.brand_name || medicine.name}
                              >
                                {medicine.brand_name || medicine.name}
                              </h3>
                              {medicine.generic_name && (
                                <p className="text-[11px] text-slate-500 truncate">{medicine.generic_name}</p>
                              )}
                              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                {medicine.strength} {medicine.dosage_form}
                              </p>

                              <div className="flex items-center justify-between mt-auto pt-2 border-t border-slate-100">
                                <span className="text-xs font-bold text-emerald-700">
                                  {formatKSh(medicine.unit_price)}
                                </span>
                                <span
                                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                                    outOfStock
                                      ? 'bg-red-100 text-red-700'
                                      : lowStock
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {outOfStock ? '0' : `${stock}`}
                                </span>
                              </div>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addToCart(medicine);
                                }}
                                disabled={outOfStock}
                                className={`w-full mt-2 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                                  outOfStock
                                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                                    : lowStock
                                    ? 'bg-amber-600 text-white hover:bg-amber-700'
                                    : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                }`}
                              >
                                {outOfStock ? 'Depleted' : 'Add to Cart'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>

        {/* ============ RIGHT SIDE - Cart ============ */}
        <div className="w-[400px] xl:w-[430px] bg-white border-l border-slate-200 flex flex-col overflow-hidden flex-shrink-0">
          {/* Cart Header */}
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShoppingCart size={18} className="text-emerald-700" />
                <span className="font-semibold text-slate-900 text-sm">
                  Cart ({cartItems.reduce((s, i) => s + i.quantity, 0)})
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {holdedSales.length > 0 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowHeldMenu((v) => !v)}
                      className="flex items-center gap-1 px-2 py-1 bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-xs font-semibold hover:bg-amber-200"
                    >
                      <Clock size={13} />
                      <span>{holdedSales.length} Held</span>
                    </button>
                    {showHeldMenu && (
                      <div className="absolute right-0 top-full mt-1 w-64 bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden">
                        <div className="px-3 py-2 bg-slate-50 border-b border-slate-100 text-[11px] font-semibold text-slate-600">
                          Saved Held Sales
                        </div>
                        <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                          {holdedSales.map((held, idx) => (
                            <div
                              key={held.id}
                              onClick={() => recallHeldSale(held.id)}
                              className="px-3 py-2.5 hover:bg-emerald-50 cursor-pointer flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-900 truncate">
                                  Sale #{idx + 1} {held.customer_name ? `— ${held.customer_name}` : ''}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {held.items.reduce((s, i) => s + i.quantity, 0)} items &bull;{' '}
                                  {new Date(held.created_at).toLocaleTimeString('en-KE', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => deleteHeldSale(held.id, e)}
                                title="Discard held sale"
                                className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded"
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
                  className="flex items-center gap-1 px-2.5 py-1 bg-amber-500 text-white rounded-lg text-xs font-semibold hover:bg-amber-600 disabled:opacity-40"
                >
                  <Clock size={13} />
                  Hold
                </button>
                <button
                  type="button"
                  onClick={clearCart}
                  disabled={cartItems.length === 0}
                  className="flex items-center gap-1 px-2.5 py-1 bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold hover:bg-red-100 hover:text-red-700 disabled:opacity-40"
                >
                  <RotateCcw size={13} />
                  Clear
                </button>
              </div>
            </div>
          </div>

          {/* Live AI Drug Interaction Banner */}
          {cartItems.length >= 2 && (interactionLoading || showInteractionBanner) && (
            <div
              className={`px-3.5 py-2.5 border-b text-xs ${
                interactionLoading
                  ? 'bg-slate-50 border-slate-200 text-slate-600'
                  : hasSevereInteraction
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              {interactionLoading ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                  <span className="font-medium">Checking drug interactions...</span>
                </div>
              ) : (
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-bold">
                      <ShieldAlert
                        size={15}
                        className={hasSevereInteraction ? 'text-red-600' : 'text-amber-600'}
                      />
                      <span>
                        {interactionResult!.alerts.length} Interaction{' '}
                        {interactionResult!.alerts.length === 1 ? 'Warning' : 'Warnings'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setInteractionsExpanded((v) => !v)}
                        className="p-0.5 rounded hover:bg-black/5"
                        title="Toggle details"
                      >
                        {interactionsExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => setInteractionsDismissedKey(cartDrugKey)}
                        className="p-0.5 rounded hover:bg-black/5"
                        title="Acknowledge & dismiss"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                  {interactionsExpanded && (
                    <div className="mt-2 space-y-1.5 max-h-36 overflow-y-auto pr-1">
                      {interactionResult!.alerts.map((alert, idx) => (
                        <div
                          key={idx}
                          className="p-2 rounded-lg bg-white/80 border border-black/10 space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[11px]">
                              {alert.drugs.join(' + ')}
                            </span>
                            <span
                              className={`text-[9px] uppercase font-bold px-1.5 py-0.5 rounded ${
                                alert.severity === 'severe'
                                  ? 'bg-red-600 text-white'
                                  : alert.severity === 'moderate'
                                  ? 'bg-amber-500 text-white'
                                  : 'bg-slate-500 text-white'
                              }`}
                            >
                              {alert.severity}
                            </span>
                          </div>
                          <p className="text-[11px] leading-snug opacity-90">{alert.description}</p>
                          <p className="text-[10px] font-semibold opacity-95">
                            Advice: {alert.recommendation}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {cartItems.length >= 2 &&
            !interactionLoading &&
            interactionResult &&
            !interactionResult.has_interactions && (
              <div className="px-3.5 py-1.5 border-b border-emerald-100 bg-emerald-50/70 text-emerald-800 text-[11px] flex items-center gap-1.5 font-medium">
                <ShieldCheck size={13} className="text-emerald-600 flex-shrink-0" />
                <span>No major drug interactions detected</span>
              </div>
            )}

          {/* Cart Items */}
          <div className="flex-1 overflow-y-auto">
            {cartItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-400 px-6 text-center">
                <ShoppingCart size={44} className="mb-3 text-slate-200" />
                <p className="font-medium text-slate-500">Cart is empty</p>
                <p className="text-xs mt-1">
                  Scan a barcode (Enter) or click any medicine card to add it here.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {cartItems.map((item) => (
                  <div key={item.id} className="px-4 py-2.5 hover:bg-slate-50">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h4 className="text-xs font-semibold text-slate-900 truncate">
                            {item.medicine_name}
                          </h4>
                          {item.vat_rate === 0 ? (
                            <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-slate-100 text-slate-600">
                              Exempt
                            </span>
                          ) : (
                            <span className="text-[9px] font-semibold px-1 py-0.5 rounded bg-emerald-50 text-emerald-700">
                              {item.vat_rate}% VAT
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">
                          {item.strength} {item.dosage_form} &bull; {formatKSh(item.unit_price)} each
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeFromCart(item.id)}
                        className="p-1 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between mt-2">
                      <div className="flex items-center border border-slate-200 rounded-lg bg-white">
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          className="p-1 text-slate-600 hover:bg-slate-100 rounded-l-lg"
                        >
                          <Minus size={13} />
                        </button>
                        <span className="px-2.5 py-0.5 text-xs font-semibold text-slate-900 min-w-[34px] text-center">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          disabled={item.quantity >= item.max_quantity}
                          className="p-1 text-slate-600 hover:bg-slate-100 rounded-r-lg disabled:opacity-40"
                        >
                          <Plus size={13} />
                        </button>
                      </div>

                      <span className="text-xs font-bold text-slate-900">{formatKSh(item.subtotal)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Customer Allergy Alert Banner */}
          {customer?.allergies &&
            !['', 'none', 'none known', 'nil', 'n/a', 'na', 'no known allergies', 'nkda'].includes(
              customer.allergies.trim().toLowerCase()
            ) && (
            <div className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800 flex items-center gap-2">
              <AlertTriangle size={14} className="text-red-600 shrink-0" />
              <span>
                <strong>Allergy alert ({customer.name}):</strong> {customer.allergies}
              </span>
            </div>
          )}

          {/* Customer & Prescription */}
          {(cartItems.length > 0 || customer || prescription) && (
            <div className="border-t border-slate-200 px-4 py-2.5 grid grid-cols-2 gap-2 bg-slate-50">
              <div className="relative">
                <div className="relative">
                  <User size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={customer ? customer.name : customerSearch}
                    onChange={(e) => {
                      setCustomer(null);
                      handleCustomerSearch(e.target.value);
                    }}
                    onFocus={() => customerSearch.length >= 2 && setShowCustomerDropdown(true)}
                    onBlur={() => setTimeout(() => setShowCustomerDropdown(false), 200)}
                    placeholder="Customer..."
                    className="w-full pl-8 pr-6 py-1.5 border border-slate-200 rounded-lg text-xs focus:ring-1 focus:ring-emerald-500 bg-white"
                  />
                  {customer && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomer(null);
                        setCustomerSearch('');
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                {showCustomerDropdown && customerResults.length > 0 && (
                  <div className="absolute bottom-full mb-1 z-20 w-56 bg-white border border-slate-200 rounded-lg shadow-lg max-h-40 overflow-y-auto">
                    {customerResults.map((c) => (
                      <button
                        type="button"
                        key={c.id}
                        onClick={() => {
                          setCustomer(c);
                          setCustomerSearch('');
                          setShowCustomerDropdown(false);
                        }}
                        className="w-full px-3 py-2 text-left text-xs hover:bg-emerald-50"
                      >
                        <div className="font-semibold">{c.name}</div>
                        <div className="text-[11px] text-slate-500">{c.phone}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="relative">
                <div className="relative">
                  <FileText size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={prescription ? `Rx #${prescription.id}` : prescriptionSearch}
                    onChange={(e) => {
                      setPrescription(null);
                      handlePrescriptionSearch(e.target.value);
                    }}
                    onFocus={() => prescriptionSearch.length >= 2 && setShowPrescriptionDropdown(true)}
                    onBlur={() => setTimeout(() => setShowPrescriptionDropdown(false), 200)}
                    placeholder="Rx (optional)..."
                    className="w-full pl-8 pr-6 py-1.5 border border-slate-200 rounded-lg text-xs focus:ring-1 focus:ring-emerald-500 bg-white"
                  />
                  {prescription && (
                    <button
                      type="button"
                      onClick={() => {
                        setPrescription(null);
                        setPrescriptionSearch('');
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                {showPrescriptionDropdown && prescriptionResults.length > 0 && (
                  <div className="absolute right-0 bottom-full mb-1 z-20 w-56 bg-white border border-slate-200 rounded-lg shadow-lg max-h-40 overflow-y-auto">
                    {prescriptionResults.map((p) => (
                      <button
                        type="button"
                        key={p.id}
                        onClick={() => {
                          setPrescription(p);
                          setPrescriptionSearch('');
                          setShowPrescriptionDropdown(false);
                        }}
                        className="w-full px-3 py-2 text-left text-xs hover:bg-emerald-50"
                      >
                        <div className="font-semibold">Rx #{p.id} - Dr. {p.doctor_name}</div>
                        <div className="text-[11px] text-slate-500">{p.patient_name}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Summary & Payment */}
          {cartItems.length > 0 && (
            <div className="border-t border-slate-200 px-4 py-3 space-y-2.5 bg-white">
              {/* Discount */}
              <div className="flex items-center justify-between gap-3">
                <label className="text-xs font-medium text-slate-500 whitespace-nowrap">Discount</label>
                <div className="flex w-44">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={discount || ''}
                    onChange={(e) => setDiscount(Number(e.target.value) || 0)}
                    className="w-full px-2.5 py-1 border border-r-0 border-slate-300 rounded-l-lg text-xs focus:ring-1 focus:ring-emerald-500"
                    placeholder="0"
                  />
                  <select
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value as 'amount' | 'percent')}
                    className="px-2 py-1 border border-slate-300 rounded-r-lg text-xs bg-slate-50 focus:ring-1 focus:ring-emerald-500"
                  >
                    <option value="amount">KSh</option>
                    <option value="percent">%</option>
                  </select>
                </div>
              </div>

              {/* Per-Item VAT Breakdown */}
              <div className="space-y-1 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatKSh(subtotal)}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-medium">
                    <span>Discount</span>
                    <span>-{formatKSh(discountAmount)}</span>
                  </div>
                )}
                {exemptAmount > 0 && (
                  <div className="flex justify-between text-slate-500">
                    <span>VAT-Exempt Items</span>
                    <span>{formatKSh(exemptAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>{vat === 0 ? 'VAT (Exempt)' : 'VAT (per item)'}</span>
                  <span>{formatKSh(vat)}</span>
                </div>
                <div className="flex justify-between font-bold text-slate-900 text-base pt-1.5 border-t border-slate-200">
                  <span>Total</span>
                  <span className="text-emerald-700">{formatKSh(total)}</span>
                </div>
              </div>

              {/* Payment Method */}
              <div className="grid grid-cols-5 gap-1">
                {([
                  { key: 'cash', label: 'Cash', icon: Banknote },
                  { key: 'mpesa', label: 'M-Pesa', icon: Smartphone },
                  { key: 'card', label: 'Card', icon: CreditCard },
                  { key: 'insurance', label: 'Insurance', icon: FileText },
                  { key: 'credit', label: 'Credit', icon: Clock },
                ] as const).map(({ key, label, icon: Icon }) => (
                  <button
                    type="button"
                    key={key}
                    disabled={key === 'mpesa'}
                    aria-describedby={key === 'mpesa' ? 'mpesa-unavailable' : undefined}
                    title={key === 'mpesa' ? 'Retail M-Pesa unavailable; no payment prompt' : undefined}
                    onClick={() => { if (key !== 'mpesa') setPaymentMethod(key); }}
                    className={`flex flex-col items-center gap-0.5 py-1.5 px-1 rounded-lg text-[10px] font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      paymentMethod === key
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-400'
                        : 'bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <Icon size={15} />
                    {label}
                    {key === 'mpesa' && <span className="text-[8px]">Unavailable</span>}
                  </button>
                ))}
              </div>
              <p id="mpesa-unavailable" role="status" className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-xs text-amber-900">{MPESA_UNAVAILABLE}</p>

              {/* Cash Tendered */}
              {(paymentMethod === 'cash' || paymentMethod === 'credit') && (
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-semibold">
                      KSh
                    </span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={amountPaid}
                      onChange={(e) => setAmountPaid(e.target.value)}
                      className="w-full pl-11 pr-3 py-1.5 border border-slate-300 rounded-lg text-sm font-bold focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  {paymentMethod === 'cash' && change > 0 && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 text-right whitespace-nowrap">
                      <div className="text-[9px] font-semibold text-emerald-700 uppercase">Change</div>
                      <div className="text-xs font-bold text-emerald-800">{formatKSh(change)}</div>
                    </div>
                  )}
                </div>
              )}

              {/* Complete Sale Button */}
              <button
                type="button"
                onClick={completeSale}
                disabled={processing || cartItems.length === 0 || paymentMethod === 'mpesa'}
                className="w-full py-2.5 bg-emerald-600 text-white rounded-xl font-bold text-sm hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors shadow-sm"
              >
                {processing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <CheckCircle size={18} />
                    Complete Sale &mdash; {formatKSh(total)}
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* ============ SALE SUCCESS MODAL ============ */}
        {showSaleModal && saleResult && (
          <div className="fixed inset-0 z-50 overflow-y-auto print:hidden">
            <div className="flex items-center justify-center min-h-screen px-4 py-8">
              <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm" />
              <div className="relative bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
                <div className="bg-emerald-700 px-6 py-6 text-center text-white">
                  <CheckCircle size={52} className="mx-auto text-emerald-200 mb-2" />
                  <h2 className="text-xl font-bold">Sale Complete!</h2>
                  <p className="text-emerald-100 text-xs mt-1 font-mono">
                    {saleResult.invoice_number}
                    {saleResult.payment_reference ? ` • ${saleResult.payment_reference}` : ''}
                  </p>
                </div>

                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-slate-500">Payment Method</span>
                      <p className="font-semibold text-slate-900 uppercase">{saleResult.payment_method}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">Cashier</span>
                      <p className="font-semibold text-slate-900 truncate">{saleResult.cashier_name}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">Subtotal</span>
                      <p className="font-semibold text-slate-900">{formatKSh(saleResult.subtotal)}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">VAT</span>
                      <p className="font-semibold text-slate-900">{formatKSh(saleResult.vat_amount)}</p>
                    </div>
                    {saleResult.discount_amount > 0 && (
                      <div>
                        <span className="text-slate-500">Discount</span>
                        <p className="font-semibold text-emerald-700">-{formatKSh(saleResult.discount_amount)}</p>
                      </div>
                    )}
                    <div>
                      <span className="text-slate-500">Total Due</span>
                      <p className="font-bold text-emerald-700 text-base">{formatKSh(saleResult.total)}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">Amount Paid</span>
                      <p className="font-semibold text-slate-900">{formatKSh(saleResult.amount_paid)}</p>
                    </div>
                    {saleResult.change_amount > 0 && (
                      <div className="col-span-2 bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center justify-between">
                        <span className="text-emerald-700 font-semibold">Change to Give</span>
                        <span className="font-bold text-emerald-800 text-xl">
                          {formatKSh(saleResult.change_amount)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Dispensed Items */}
                  <div className="border-t border-slate-200 pt-3">
                    <h4 className="text-xs font-semibold text-slate-700 mb-2">
                      Dispensed Items ({saleResult.items.reduce((s, i) => s + i.quantity, 0)})
                    </h4>
                    <div className="max-h-36 overflow-y-auto space-y-1.5">
                      {saleResult.items.map((item, idx) => (
                        <div key={idx} className="flex justify-between text-xs gap-2">
                          <span className="text-slate-700 truncate">
                            {item.medicine_name} ({item.quantity}x)
                            {item.vat_rate === 0 && (
                              <span className="ml-1 text-[10px] text-slate-400">(Exempt)</span>
                            )}
                          </span>
                          <span className="text-slate-900 font-semibold whitespace-nowrap">
                            {formatKSh(item.subtotal)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* AI Patient Counseling Slip */}
                  <div className="border-t border-slate-200 pt-3">
                    {!counselingSlip ? (
                      <button
                        type="button"
                        onClick={generateCounselingSlip}
                        disabled={counselingLoading}
                        className="w-full py-2 px-3 rounded-xl border border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                      >
                        {counselingLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles size={14} />
                        )}
                        <span>{counselingLoading ? 'Generating Counseling Slip...' : 'Generate Patient Counseling Slip'}</span>
                      </button>
                    ) : (
                      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 space-y-1.5">
                        <div className="flex items-center justify-between font-bold text-emerald-800">
                          <span className="flex items-center gap-1.5">
                            <Sparkles size={13} />
                            Patient Counseling Notes
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(counselingSlip);
                              toast.success('Counseling notes copied');
                            }}
                            className="p-1 rounded hover:bg-emerald-100"
                            title="Copy counseling notes"
                          >
                            <Copy size={12} />
                          </button>
                        </div>
                        <p className="whitespace-pre-line leading-relaxed text-[11px]">{counselingSlip}</p>
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={copyReceiptText}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2.5 border border-slate-300 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50"
                    >
                      <Receipt size={15} />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={printReceipt}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2.5 border border-emerald-300 text-emerald-800 bg-emerald-50 rounded-xl text-xs font-semibold hover:bg-emerald-100"
                    >
                      <Printer size={15} />
                      Print 80mm
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSaleModal(false)}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-semibold hover:bg-emerald-700"
                    >
                      <CheckCircle size={15} />
                      Done
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ============ 80mm THERMAL PRINT RECEIPT (Hidden on Screen) ============ */}
      {saleResult && (
        <div id="thermal-receipt" className="hidden print:block text-black font-mono text-[11px]">
          <div className="text-center border-b border-dashed border-black pb-2 mb-2">
            <div className="font-bold text-sm tracking-wide">HAUZRAL PHARMACY</div>
            <div>Kenyatta Avenue, Nairobi</div>
            <div>PPB Lic: PPB/RET/2026/04918</div>
          </div>

          <div className="space-y-0.5 mb-2 border-b border-dashed border-black pb-2">
            <div className="flex justify-between">
              <span>Invoice:</span>
              <span>{saleResult.invoice_number}</span>
            </div>
            {saleResult.payment_reference && (
              <div className="flex justify-between">
                <span>Ref:</span>
                <span>{saleResult.payment_reference}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Date:</span>
              <span>{new Date(saleResult.created_at).toLocaleString('en-KE')}</span>
            </div>
            <div className="flex justify-between">
              <span>Cashier:</span>
              <span>{saleResult.cashier_name || 'Staff'}</span>
            </div>
            {saleResult.customer_name && (
              <div className="flex justify-between">
                <span>Customer:</span>
                <span>{saleResult.customer_name}</span>
              </div>
            )}
          </div>

          <div className="border-b border-dashed border-black pb-2 mb-2 space-y-1">
            <div className="flex justify-between font-bold border-b border-black pb-0.5">
              <span>ITEM</span>
              <span>AMT (KSh)</span>
            </div>
            {saleResult.items.map((it, idx) => (
              <div key={idx}>
                <div className="font-semibold">
                  {it.medicine_name} {it.strength}
                </div>
                <div className="flex justify-between pl-2">
                  <span>
                    {it.quantity} x {it.unit_price.toFixed(2)}
                    {it.vat_rate === 0 ? ' [E]' : ''}
                  </span>
                  <span>{it.subtotal.toFixed(2)}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-0.5 border-b border-dashed border-black pb-2 mb-2">
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span>{saleResult.subtotal.toFixed(2)}</span>
            </div>
            {saleResult.discount_amount > 0 && (
              <div className="flex justify-between">
                <span>Discount:</span>
                <span>-{saleResult.discount_amount.toFixed(2)}</span>
              </div>
            )}
            {saleResult.exempt_amount > 0 && (
              <div className="flex justify-between">
                <span>Exempt [E]:</span>
                <span>{saleResult.exempt_amount.toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>VAT:</span>
              <span>{saleResult.vat_amount.toFixed(2)}</span>
            </div>
            <div className="flex justify-between font-bold text-xs pt-1 border-t border-black">
              <span>TOTAL (KSh):</span>
              <span>{saleResult.total.toFixed(2)}</span>
            </div>
            <div className="flex justify-between pt-1">
              <span>Paid ({saleResult.payment_method.toUpperCase()}):</span>
              <span>{saleResult.amount_paid.toFixed(2)}</span>
            </div>
            {saleResult.change_amount > 0 && (
              <div className="flex justify-between font-bold">
                <span>Change:</span>
                <span>{saleResult.change_amount.toFixed(2)}</span>
              </div>
            )}
          </div>

          {counselingSlip && (
            <div className="border-b border-dashed border-black pb-2 mb-2">
              <div className="font-bold mb-1">COUNSELING NOTES:</div>
              <div className="whitespace-pre-line">{counselingSlip}</div>
            </div>
          )}

          <div className="text-center pt-1">
            <div>Thank you for visiting Hauzral!</div>
            <div>Wishing you a speedy recovery.</div>
          </div>
        </div>
      )}
    </>
  );
};

export default POS;
