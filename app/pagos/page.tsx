'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';

interface PagoOrder {
  order_id: string;
  cliente_name?: string;
  customer_name?: string;
  phone?: string;
  status: string;
  cantidad?: number;
  metodo_pago?: string;
  total_usd?: string | number;
  total_bs?: string | number;
  fuente_comprobante?: string | null;
  comprobante_url?: string | null;
  ultimo_ref?: string | null;
  ultimo_monto?: string | number | null;
  motivo_revision?: string | null;
  created_at?: string | number;
  updated_at?: string | number;
}

interface SmsEntry {
  id: string | number;
  referencia?: string | number | null;
  monto?: string | number | null;
  telefono_origen?: string | null;
  created_at?: string | number | null;
  conciliado?: boolean | number | string | null;
  status?: string | null;
  estado?: string | null;
  order_id?: string | null;
}

type PaymentAction = 'reconcile' | 'approve_manual' | 'reject' | 'archive';
type FilterTab = 'PENDIENTES' | 'CONCILIADOS' | 'TODOS';

const STORAGE_PIN_KEY = 'sifrina_admin_pin';

const PENDING_STATUSES = new Set([
  'ESPERANDO_PAGO',
  'LISTO_PARA_PAGO',
  'PENDIENTE_VALIDACION_BANCARIA',
  'REVISION_MANUAL',
  'ARMANDO',
]);

const CLOSED_STATUSES = new Set([
  'PAGADO_COCINA',
  'EN_RUTA',
  'ENTREGADO_AUTO',
  'CANCELADO_INACTIVIDAD',
]);

function getStatusBadgeStyle(status: string): string {
  switch (status) {
    case 'REVISION_MANUAL':
      return 'bg-red-950/80 text-red-300 border-red-600/80';
    case 'PENDIENTE_VALIDACION_BANCARIA':
      return 'bg-orange-950/80 text-orange-300 border-orange-600/80';
    case 'ESPERANDO_PAGO':
      return 'bg-yellow-950/80 text-yellow-300 border-yellow-600/80';
    case 'LISTO_PARA_PAGO':
      return 'bg-cyan-950/80 text-cyan-300 border-cyan-600/80';
    case 'ARMANDO':
      return 'bg-amber-950/80 text-amber-300 border-amber-600/80';
    case 'PAGADO_COCINA':
    case 'EN_RUTA':
    case 'ENTREGADO_AUTO':
      return 'bg-emerald-950/80 text-emerald-300 border-emerald-600/80';
    case 'CANCELADO_INACTIVIDAD':
      return 'bg-neutral-900 text-neutral-400 border-neutral-700';
    default:
      return 'bg-neutral-900 text-neutral-300 border-neutral-700';
  }
}

function getFuenteBadge(fuente?: string | null): { label: string; className: string } {
  const normalized = String(fuente || '').toUpperCase().trim();
  if (normalized.includes('OCR') || normalized.includes('IMAGEN')) {
    return {
      label: 'IMAGEN OCR',
      className: 'bg-sky-950/90 text-sky-300 border-sky-500/70',
    };
  }
  if (normalized.includes('TEXTO')) {
    return {
      label: 'TEXTO ESCRITO',
      className: 'bg-violet-950/90 text-violet-300 border-violet-500/70',
    };
  }
  return {
    label: 'SIN ENVÍO',
    className: 'bg-neutral-900 text-neutral-400 border-neutral-700',
  };
}

function parseTimestamp(value?: string | number | null): number {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'number') return value < 10000000000 ? value * 1000 : value;
  const parsed = Date.parse(String(value));
  return isNaN(parsed) ? 0 : parsed;
}

function formatCaracasDateTime(value?: string | number | null): string {
  if (!value) return '—';
  const ts = parseTimestamp(value);
  if (!ts) return String(value);
  try {
    return new Date(ts).toLocaleString('es-VE', {
      timeZone: 'America/Caracas',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return String(value);
  }
}

function isSmsConciliado(sms: SmsEntry): boolean {
  if (typeof sms.conciliado === 'boolean') return sms.conciliado;
  if (typeof sms.conciliado === 'number') return sms.conciliado === 1;
  if (typeof sms.conciliado === 'string') {
    const val = sms.conciliado.toUpperCase().trim();
    if (val === 'TRUE' || val === '1' || val === 'SI' || val === 'CONCILIADO') return true;
  }
  const st = String(sms.status || sms.estado || '').toUpperCase().trim();
  if (st === 'CONCILIADO' || st === 'USADO' || st === 'MATCHED') return true;
  if (sms.order_id && String(sms.order_id).trim() !== '') return true;
  return false;
}

export default function AdminPagosPage() {
  const [pin, setPin] = useState<string>('');
  const [pinInput, setPinInput] = useState<string>('');
  const [isReady, setIsReady] = useState(false);
  const [isVerifyingPin, setIsVerifyingPin] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [orders, setOrders] = useState<PagoOrder[]>([]);
  const [smsPool, setSmsPool] = useState<SmsEntry[]>([]);
  const [serverTime, setServerTime] = useState<string | null>(null);

  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isCleaningClosed, setIsCleaningClosed] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<FilterTab>('PENDIENTES');
  const [busyOrderKey, setBusyOrderKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Verificar PIN guardado en sessionStorage al montar
  useEffect(() => {
    try {
      const savedPin = sessionStorage.getItem(STORAGE_PIN_KEY);
      if (savedPin) {
        setPin(savedPin);
      }
    } catch {
      // sessionStorage no disponible
    } finally {
      setIsReady(true);
    }
  }, []);

  const fetchPagos = useCallback(
    async (activePin?: string): Promise<boolean> => {
      const pinToUse = activePin ?? pin;
      if (!pinToUse) return false;

      setIsLoading(true);
      try {
        const res = await fetch('/api/pagos', {
          method: 'GET',
          headers: {
            'x-admin-pin': pinToUse,
            'Cache-Control': 'no-cache',
          },
          cache: 'no-store',
        });

        const data = await res.json().catch(() => ({}));

        if (res.status === 401) {
          try {
            sessionStorage.removeItem(STORAGE_PIN_KEY);
          } catch {
            // ignorar
          }
          setPin('');
          setAuthError(data?.error || 'PIN inválido');
          return false;
        }

        if (!res.ok) {
          setFeedback({
            type: 'err',
            text: data?.error || `Error consultando pagos (${res.status})`,
          });
          return false;
        }

        setAuthError(null);
        setOrders(Array.isArray(data?.orders) ? data.orders : []);
        setSmsPool(Array.isArray(data?.smsPool) ? data.smsPool : []);
        setServerTime(data?.serverTime ? String(data.serverTime) : new Date().toISOString());
        return true;
      } catch (err) {
        console.error('[Pagos UI] Error:', err);
        setFeedback({
          type: 'err',
          text: 'Error de red consultando la trazabilidad de pagos.',
        });
        return false;
      } finally {
        setIsLoading(false);
      }
    },
    [pin]
  );

  // Carga inicial cuando hay PIN en sessionStorage
  useEffect(() => {
    if (pin) {
      fetchPagos(pin);
    }
  }, [pin, fetchPagos]);

  // Auto-refresh cada 15 segundos
  useEffect(() => {
    if (!pin || !autoRefresh) return;
    const interval = setInterval(() => {
      fetchPagos(pin);
    }, 15000);
    return () => clearInterval(interval);
  }, [pin, autoRefresh, fetchPagos]);

  // Validar PIN contra GET /api/pagos antes de guardarlo en sessionStorage
  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (!cleaned) {
      setAuthError('Ingresa el PIN administrativo.');
      return;
    }

    setAuthError(null);
    setIsVerifyingPin(true);
    try {
      const res = await fetch('/api/pagos', {
        method: 'GET',
        headers: {
          'x-admin-pin': cleaned,
          'Cache-Control': 'no-cache',
        },
        cache: 'no-store',
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        setAuthError(data?.error || 'PIN inválido');
        return;
      }

      if (!res.ok) {
        setAuthError(data?.error || `Error del servidor (${res.status})`);
        return;
      }

      try {
        sessionStorage.setItem(STORAGE_PIN_KEY, cleaned);
      } catch {
        // ignorar
      }

      setOrders(Array.isArray(data?.orders) ? data.orders : []);
      setSmsPool(Array.isArray(data?.smsPool) ? data.smsPool : []);
      setServerTime(data?.serverTime ? String(data.serverTime) : new Date().toISOString());
      setPin(cleaned);
      setPinInput('');
    } catch {
      setAuthError('Error de conexión al verificar el PIN.');
    } finally {
      setIsVerifyingPin(false);
    }
  };

  const handleLogout = () => {
    try {
      sessionStorage.removeItem(STORAGE_PIN_KEY);
    } catch {
      // ignorar
    }
    setPin('');
    setOrders([]);
    setSmsPool([]);
    setFeedback(null);
  };

  const handleOrderAction = async (order: PagoOrder, action: PaymentAction) => {
    if (action === 'approve_manual') {
      const cliente = order.cliente_name || order.customer_name || 'Cliente';
      const confirmed = window.confirm(
        `¿Confirmar APROBACIÓN MANUAL para ${order.order_id} (${cliente}) por ${order.total_bs || ''} / ${order.total_usd || ''}?`
      );
      if (!confirmed) return;
    }

    const actionKey = `${order.order_id}:${action}`;
    setBusyOrderKey(actionKey);
    setFeedback(null);

    try {
      const payload =
        action === 'archive'
          ? {
              action: 'archive',
              phone: order.phone || '',
              order_id: order.order_id,
            }
          : {
              action,
              phone: order.phone || '',
              order_id: order.order_id,
              referencia: order.ultimo_ref || '',
            };

      const res = await fetch('/api/pagos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pin': pin,
        },
        body: JSON.stringify(payload),
      });

      if (res.status === 401) {
        handleLogout();
        setAuthError('PIN inválido');
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: 'err',
          text: data?.error || `No se pudo ejecutar "${action}" en ${order.order_id}.`,
        });
      } else {
        const actionLabels: Record<PaymentAction, string> = {
          reconcile: 'Re-conciliación ejecutada',
          approve_manual: 'Pago aprobado manualmente',
          reject: 'Comprobante solicitado al cliente',
          archive: 'Orden sacada de espera',
        };
        setFeedback({
          type: 'ok',
          text: `${actionLabels[action]} para ${order.order_id}.`,
        });
      }

      await fetchPagos(pin);
    } catch (err) {
      console.error('[Pagos UI] Error ejecutando acción:', err);
      setFeedback({
        type: 'err',
        text: `Error de red al ejecutar acción en ${order.order_id}.`,
      });
    } finally {
      setBusyOrderKey(null);
    }
  };

  // Ordenar órdenes por más reciente
  const sortedOrders = [...orders].sort((a, b) => {
    const ta = parseTimestamp(a.updated_at || a.created_at);
    const tb = parseTimestamp(b.updated_at || b.created_at);
    return tb - ta;
  });

  const pendingOrders = sortedOrders.filter((o) =>
    PENDING_STATUSES.has(String(o.status || '').toUpperCase().trim())
  );
  const closedOrders = sortedOrders.filter((o) =>
    CLOSED_STATUSES.has(String(o.status || '').toUpperCase().trim())
  );

  const visibleOrders =
    activeTab === 'PENDIENTES'
      ? pendingOrders
      : activeTab === 'CONCILIADOS'
      ? closedOrders
      : sortedOrders;

  const handleCleanConciliated = async () => {
    if (closedOrders.length === 0) return;
    const confirmed = window.confirm(
      `¿Archivar ${closedOrders.length} orden(es) conciliada(s) / cerrada(s)?`
    );
    if (!confirmed) return;

    setIsCleaningClosed(true);
    setFeedback(null);
    let successCount = 0;

    try {
      const results = await Promise.all(
        closedOrders.map((order) =>
          fetch('/api/pagos', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-admin-pin': pin,
            },
            body: JSON.stringify({
              action: 'archive',
              phone: order.phone || '',
              order_id: order.order_id,
            }),
          })
        )
      );

      for (const r of results) {
        if (r.status === 401) {
          handleLogout();
          setAuthError('PIN inválido');
          return;
        }
        if (r.ok) successCount += 1;
      }

      setFeedback({
        type: successCount > 0 ? 'ok' : 'err',
        text:
          successCount > 0
            ? `Se archivaron ${successCount} orden(es) conciliada(s).`
            : 'No se pudieron archivar las órdenes conciliadas.',
      });

      await fetchPagos(pin);
    } catch (err) {
      console.error('[Pagos UI] Error limpiando conciliados:', err);
      setFeedback({
        type: 'err',
        text: 'Error de red al limpiar órdenes conciliadas.',
      });
    } finally {
      setIsCleaningClosed(false);
    }
  };

  // Ordenar SMS Pool por más reciente
  const sortedSmsPool = [...smsPool].sort((a, b) => {
    const ta = parseTimestamp(a.created_at);
    const tb = parseTimestamp(b.created_at);
    if (tb !== ta) return tb - ta;
    return Number(b.id || 0) - Number(a.id || 0);
  });

  if (!isReady) {
    return (
      <div className="min-h-screen bg-black text-neutral-300 font-mono flex items-center justify-center text-xs">
        Cargando consola administrativa...
      </div>
    );
  }

  // Pantalla de acceso solicitando PIN administrativo
  if (!pin) {
    return (
      <div className="min-h-screen bg-black text-neutral-200 font-mono flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-xl p-6 shadow-2xl">
          <div className="flex items-center gap-2 mb-4">
            <span className="bg-yellow-400 text-black font-black px-2 py-0.5 rounded text-xs tracking-wider">
              SIFRINA CCS
            </span>
            <span className="text-neutral-400 text-xs font-bold">ADMIN PAGOS</span>
          </div>

          <h1 className="text-sm font-black text-white uppercase tracking-wide mb-1">
            Acceso Administrativo
          </h1>
          <p className="text-xs text-neutral-400 mb-4">
            Ingresa el PIN para acceder a la trazabilidad de pagos.
          </p>

          {authError && (
            <div className="mb-3 p-2.5 rounded bg-red-950/80 border border-red-700 text-red-300 text-xs font-bold">
              {authError}
            </div>
          )}

          <form onSubmit={handlePinSubmit} className="space-y-3">
            <div>
              <label className="block text-[11px] text-neutral-400 font-bold uppercase mb-1">
                PIN Administrativo
              </label>
              <input
                type="password"
                autoFocus
                disabled={isVerifyingPin}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-black border border-neutral-700 focus:border-yellow-400 rounded-lg px-3 py-2.5 text-yellow-400 text-sm font-bold tracking-wider outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isVerifyingPin}
              className="w-full bg-yellow-400 hover:bg-yellow-300 disabled:opacity-60 text-black font-black py-2.5 rounded-lg text-xs uppercase tracking-wider transition cursor-pointer"
            >
              {isVerifyingPin ? '[ VERIFICANDO... ]' : '[ INGRESAR ]'}
            </button>
          </form>

          <div className="mt-4 pt-3 border-t border-neutral-900 flex justify-between items-center text-[11px]">
            <Link href="/" className="text-neutral-500 hover:text-neutral-300">
              ← Volver al KDS
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-neutral-200 font-mono flex flex-col text-xs">
      {/* CABECERA */}
      <header className="bg-neutral-950 border-b border-neutral-800 px-3 sm:px-6 py-3 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 flex-wrap">
            <span className="bg-yellow-400 text-black font-black px-2 py-0.5 rounded text-xs tracking-wider shrink-0">
              ADMIN
            </span>
            <div>
              <h1 className="text-sm sm:text-base font-black text-yellow-400 tracking-wide uppercase">
                SIFRINA CCS — TRAZABILIDAD DE PAGOS
              </h1>
              <div className="text-[11px] text-neutral-400 mt-0.5">
                Hora del servidor:{' '}
                <strong className="text-neutral-200">
                  {serverTime ? formatCaracasDateTime(serverTime) : '—'}
                </strong>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href="/"
              className="border border-neutral-800 hover:border-neutral-600 text-neutral-400 hover:text-neutral-200 px-2.5 py-1.5 rounded text-[11px] font-bold transition"
            >
              [ KDS ]
            </Link>

            <button
              type="button"
              onClick={() => setAutoRefresh((prev) => !prev)}
              className={`border px-2.5 py-1.5 rounded text-[11px] font-bold cursor-pointer transition ${
                autoRefresh
                  ? 'bg-emerald-950/60 border-emerald-600/70 text-emerald-300'
                  : 'bg-neutral-900 border-neutral-700 text-neutral-400'
              }`}
            >
              AUTO 15s: {autoRefresh ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={() => fetchPagos(pin)}
              disabled={isLoading}
              className="bg-yellow-400 hover:bg-yellow-300 disabled:opacity-60 text-black font-black px-3 py-1.5 rounded text-[11px] uppercase tracking-wider cursor-pointer transition"
            >
              {isLoading ? '[ ACTUALIZANDO... ]' : '[ REFRESCAR AHORA ]'}
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="border border-neutral-800 hover:border-red-700/70 text-neutral-500 hover:text-red-300 px-2.5 py-1.5 rounded text-[11px] font-bold cursor-pointer transition"
              title="Cerrar sesión"
            >
              [ SALIR ]
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 space-y-6">
        {feedback && (
          <div
            className={`p-3 rounded-lg border text-xs font-bold flex items-center justify-between gap-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-950/60 border-emerald-600 text-emerald-300'
                : 'bg-red-950/70 border-red-600 text-red-300'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-neutral-400 hover:text-white px-1 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* SECCIÓN 1: ÓRDENES POR PAGAR / EN REVISIÓN */}
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-neutral-800 pb-2">
            <div className="flex items-center gap-2">
              <h2 className="text-xs sm:text-sm font-black text-white uppercase tracking-wider">
                ÓRDENES POR PAGAR / EN REVISIÓN
              </h2>
              <span className="bg-yellow-500/20 text-yellow-300 border border-yellow-600/50 px-2 py-0.5 rounded font-bold text-[11px]">
                {visibleOrders.length}
              </span>
            </div>

            {/* Pestañas de filtro y botón Limpiar Conciliados */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setActiveTab('PENDIENTES')}
                className={`px-2.5 py-1 rounded text-[10px] font-black uppercase border cursor-pointer transition ${
                  activeTab === 'PENDIENTES'
                    ? 'bg-yellow-400 text-black border-yellow-300'
                    : 'bg-neutral-950 text-neutral-400 border-neutral-800 hover:border-neutral-600'
                }`}
              >
                PENDIENTES ({pendingOrders.length})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('CONCILIADOS')}
                className={`px-2.5 py-1 rounded text-[10px] font-black uppercase border cursor-pointer transition ${
                  activeTab === 'CONCILIADOS'
                    ? 'bg-emerald-500 text-black border-emerald-400'
                    : 'bg-neutral-950 text-neutral-400 border-neutral-800 hover:border-neutral-600'
                }`}
              >
                CONCILIADOS / CERRADOS ({closedOrders.length})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('TODOS')}
                className={`px-2.5 py-1 rounded text-[10px] font-black uppercase border cursor-pointer transition ${
                  activeTab === 'TODOS'
                    ? 'bg-neutral-200 text-black border-white'
                    : 'bg-neutral-950 text-neutral-400 border-neutral-800 hover:border-neutral-600'
                }`}
              >
                TODOS ({sortedOrders.length})
              </button>

              {(activeTab === 'CONCILIADOS' || activeTab === 'TODOS') && (
                <button
                  type="button"
                  disabled={isCleaningClosed || closedOrders.length === 0}
                  onClick={handleCleanConciliated}
                  className="bg-neutral-900 hover:bg-red-950/70 disabled:opacity-40 border border-neutral-700 hover:border-red-600/70 text-neutral-300 hover:text-red-200 px-2.5 py-1 rounded text-[10px] font-black uppercase cursor-pointer transition"
                >
                  {isCleaningClosed ? '[ LIMPIANDO... ]' : '[ LIMPIAR CONCILIADOS ]'}
                </button>
              )}
            </div>
          </div>

          {visibleOrders.length === 0 ? (
            <div className="bg-neutral-950 border border-neutral-800 rounded-xl p-8 text-center text-neutral-500">
              No hay órdenes en esta pestaña en este momento.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {visibleOrders.map((order) => {
                const fuenteBadge = getFuenteBadge(order.fuente_comprobante);
                const statusUpper = String(order.status || '').toUpperCase().trim();
                const cliente = order.cliente_name || order.customer_name || 'Sin nombre';
                const qty = order.cantidad || 1;
                const comprobanteUrl = order.comprobante_url?.trim() || '';

                return (
                  <article
                    key={order.order_id}
                    className={`bg-neutral-950 border rounded-xl p-3.5 flex flex-col justify-between gap-3 ${
                      statusUpper === 'REVISION_MANUAL'
                        ? 'border-red-600/80'
                        : CLOSED_STATUSES.has(statusUpper)
                        ? 'border-emerald-700/60'
                        : 'border-neutral-800'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="text-yellow-400 font-black text-sm">
                            {order.order_id}
                          </span>
                          <div className="text-white font-bold text-sm mt-0.5">{cliente}</div>
                          <div className="text-neutral-400 text-[11px]">{order.phone || 'Sin teléfono'}</div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-black uppercase text-right ${getStatusBadgeStyle(
                            statusUpper
                          )}`}
                        >
                          {statusUpper}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 bg-black border border-neutral-900 rounded-lg p-2.5 text-[11px]">
                        <div>
                          <span className="text-neutral-500 block text-[10px]">CANTIDAD</span>
                          <span className="text-neutral-100 font-bold">{qty}</span>
                        </div>
                        <div>
                          <span className="text-neutral-500 block text-[10px]">MÉTODO DE PAGO</span>
                          <span className="text-neutral-100 font-bold">
                            {order.metodo_pago || 'No definido'}
                          </span>
                        </div>
                        <div>
                          <span className="text-neutral-500 block text-[10px]">TOTAL USD</span>
                          <span className="text-yellow-300 font-black">{order.total_usd || '—'}</span>
                        </div>
                        <div>
                          <span className="text-neutral-500 block text-[10px]">TOTAL BS</span>
                          <span className="text-emerald-300 font-black">{order.total_bs || '—'}</span>
                        </div>
                      </div>

                      <div className="bg-neutral-900/60 border border-neutral-800 rounded-lg p-2.5 space-y-1.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-neutral-400 text-[10px] uppercase font-bold">
                            Origen Comprobante:
                          </span>
                          {comprobanteUrl ? (
                            <a
                              href={comprobanteUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={`px-2 py-0.5 rounded border text-[10px] font-black underline decoration-sky-400/70 hover:brightness-125 transition ${fuenteBadge.className}`}
                              title="Abrir comprobante en Google Drive"
                            >
                              {fuenteBadge.label}
                            </a>
                          ) : (
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-black ${fuenteBadge.className}`}
                            >
                              {fuenteBadge.label}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-neutral-400">Última Ref:</span>
                          <span className="text-yellow-300 font-black">
                            {order.ultimo_ref || '—'}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-neutral-400">Último Monto:</span>
                          <span className="text-neutral-100 font-bold">
                            {order.ultimo_monto ?? '—'}
                          </span>
                        </div>

                        {comprobanteUrl && (
                          <a
                            href={comprobanteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1.5 block w-full text-center bg-sky-950/80 hover:bg-sky-900 border border-sky-500/70 text-sky-200 font-black py-1.5 px-2 rounded text-[10px] uppercase tracking-wider transition"
                          >
                            [ VER COMPROBANTE ]
                          </a>
                        )}

                        {order.motivo_revision && (
                          <div className="mt-1.5 bg-red-950/70 border border-red-800/80 rounded p-1.5 text-red-200 text-[10px] font-bold">
                            MOTIVO: {order.motivo_revision}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-neutral-900">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          disabled={busyOrderKey !== null || isCleaningClosed}
                          onClick={() => handleOrderAction(order, 'reconcile')}
                          className="bg-cyan-950/70 hover:bg-cyan-900/80 disabled:opacity-50 border border-cyan-600/70 text-cyan-200 font-black py-2 px-2 rounded text-[10px] uppercase cursor-pointer transition"
                        >
                          {busyOrderKey === `${order.order_id}:reconcile`
                            ? 'PROCESANDO...'
                            : '[ RE-CONCILIAR ]'}
                        </button>

                        <button
                          type="button"
                          disabled={busyOrderKey !== null || isCleaningClosed}
                          onClick={() => handleOrderAction(order, 'approve_manual')}
                          className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-black font-black py-2 px-2 rounded text-[10px] uppercase cursor-pointer transition"
                        >
                          {busyOrderKey === `${order.order_id}:approve_manual`
                            ? 'APROBANDO...'
                            : '[ APROBAR MANUAL ]'}
                        </button>

                        <button
                          type="button"
                          disabled={busyOrderKey !== null || isCleaningClosed}
                          onClick={() => handleOrderAction(order, 'reject')}
                          className="bg-red-950/70 hover:bg-red-900/80 disabled:opacity-50 border border-red-600/70 text-red-200 font-black py-2 px-2 rounded text-[10px] uppercase cursor-pointer transition"
                        >
                          {busyOrderKey === `${order.order_id}:reject`
                            ? 'ENVIANDO...'
                            : '[ PEDIR COMPROBANTE ]'}
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={busyOrderKey !== null || isCleaningClosed}
                        onClick={() => handleOrderAction(order, 'archive')}
                        className="w-full bg-neutral-900 hover:bg-neutral-800 disabled:opacity-50 border border-neutral-700 text-neutral-300 font-bold py-1.5 px-2 rounded text-[10px] uppercase cursor-pointer transition"
                      >
                        {busyOrderKey === `${order.order_id}:archive`
                          ? 'ARCHIVANDO...'
                          : '[ SACAR DE ESPERA ]'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* SECCIÓN 2: POOL SMS BANCARIOS — CENTINELA */}
        <section className="space-y-3">
          <div className="flex items-center justify-between border-b border-neutral-800 pb-2">
            <h2 className="text-xs sm:text-sm font-black text-white uppercase tracking-wider">
              POOL SMS BANCARIOS — CENTINELA
            </h2>
            <span className="bg-cyan-950/60 text-cyan-300 border border-cyan-700/60 px-2 py-0.5 rounded font-bold text-[11px]">
              {sortedSmsPool.length} SMS
            </span>
          </div>

          <div className="bg-neutral-950 border border-neutral-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-neutral-900 border-b border-neutral-800 text-[10px] text-neutral-400 uppercase tracking-wider">
                    <th className="py-2.5 px-3">ID</th>
                    <th className="py-2.5 px-3">Referencia</th>
                    <th className="py-2.5 px-3">Monto</th>
                    <th className="py-2.5 px-3">Teléfono Origen</th>
                    <th className="py-2.5 px-3">Created At</th>
                    <th className="py-2.5 px-3 text-right">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-900">
                  {sortedSmsPool.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-neutral-500">
                        Sin mensajes bancarios registrados en el pool de Centinela.
                      </td>
                    </tr>
                  ) : (
                    sortedSmsPool.map((sms) => {
                      const refStr = String(sms.referencia ?? '—');
                      const splitIdx = Math.max(0, refStr.length - 6);
                      const refPrefix = refStr.slice(0, splitIdx);
                      const refLast6 = refStr.slice(splitIdx);
                      const conciliado = isSmsConciliado(sms);

                      return (
                        <tr
                          key={String(sms.id)}
                          className="hover:bg-neutral-900/50 transition-colors"
                        >
                          <td className="py-2.5 px-3 text-neutral-400 font-bold">#{sms.id}</td>
                          <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                            {refStr === '—' ? (
                              <span className="text-neutral-500">—</span>
                            ) : (
                              <>
                                <span className="text-neutral-500">{refPrefix}</span>
                                <span className="text-yellow-300 font-black bg-yellow-950/60 border border-yellow-700/50 px-1 py-0.5 rounded">
                                  {refLast6}
                                </span>
                              </>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-white whitespace-nowrap">
                            {sms.monto ?? '—'}
                          </td>
                          <td className="py-2.5 px-3 text-neutral-300 whitespace-nowrap">
                            {sms.telefono_origen || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-neutral-400 whitespace-nowrap">
                            {formatCaracasDateTime(sms.created_at)}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {conciliado ? (
                              <span className="inline-block bg-neutral-900 text-neutral-300 border border-neutral-700 px-2 py-0.5 rounded text-[10px] font-black">
                                CONCILIADO
                              </span>
                            ) : (
                              <span className="inline-block bg-emerald-950/80 text-emerald-300 border border-emerald-600/70 px-2 py-0.5 rounded text-[10px] font-black">
                                DISPONIBLE
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
