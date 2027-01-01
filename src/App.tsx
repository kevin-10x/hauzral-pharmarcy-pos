import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import Login from './pages/LoginPage'
import Dashboard from './pages/Dashboard'
import POS from './pages/POS'
import Inventory from './pages/Inventory'
import Customers from './pages/Customers'
import Suppliers from './pages/Suppliers'
import Prescriptions from './pages/Prescriptions'
import Reports from './pages/Reports'
import AIAssistant from './pages/AIAssistant'
import Employees from './pages/Employees'
import Settings from './pages/Settings'
import Notifications from './pages/Notifications'
import Layout from './components/Layout'

function ProtectedRoute({ children, roles }: { children: React.ReactNode; roles?: string[] }) {
  const { user, isLoading } = useAuth()

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (roles && !roles.includes(user.role)) {
    return <Navigate to="/pos" replace />
  }

  return <>{children}</>
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/payment-return" element={<main className="min-h-screen grid place-items-center bg-slate-100 p-6"><div className="max-w-md rounded-xl bg-white p-6 shadow"><h1 className="text-xl font-bold">Return to the pharmacy cashier</h1><p className="mt-3">Checkout authorization does not confirm a completed sale. The cashier must verify the payment with Paystack. Do not initiate another charge.</p></div></main>} />
      <Route
        path="/pos"
        element={
          <ProtectedRoute>
            <POS />
          </ProtectedRoute>
        }
      />
      <Route
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route path="/" element={<ProtectedRoute roles={['admin', 'manager']}><Dashboard /></ProtectedRoute>} />
        <Route path="/inventory" element={<Inventory />} />
        <Route path="/medicines" element={<Inventory />} />
        <Route path="/customers" element={<ProtectedRoute roles={['pharmacist']}><Customers /></ProtectedRoute>} />
        <Route path="/suppliers" element={<ProtectedRoute roles={['admin', 'manager']}><Suppliers /></ProtectedRoute>} />
        <Route path="/prescriptions" element={<ProtectedRoute roles={['pharmacist']}><Prescriptions /></ProtectedRoute>} />
        <Route path="/reports" element={<ProtectedRoute roles={['admin', 'manager']}><Reports /></ProtectedRoute>} />
        <Route path="/ai-assistant" element={<Navigate to="/pos" replace />} />
        <Route path="/employees" element={<ProtectedRoute roles={['admin']}><Employees /></ProtectedRoute>} />
        <Route path="/settings" element={<ProtectedRoute roles={['admin']}><Settings /></ProtectedRoute>} />
        <Route path="/notifications" element={<Navigate to="/pos" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
