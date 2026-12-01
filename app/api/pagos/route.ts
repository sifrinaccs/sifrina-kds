import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const N8N_ADMIN_PAGOS_URL = 'https://devsifrinaccs.app.n8n.cloud/webhook/admin-pagos';
const N8N_ADMIN_PAGOS_ACCION_URL = 'https://devsifrinaccs.app.n8n.cloud/webhook/admin-pagos-accion';

function isAuthorized(request: NextRequest): boolean {
  const expectedPin = process.env.ADMIN_PIN || 'Lealtad1*';
  const providedPin = request.headers.get('x-admin-pin');
  return Boolean(providedPin && providedPin === expectedPin);
}

function getN8nSecret(): string {
  return process.env.N8N_WEBHOOK_SECRET || process.env.KDS_SECRET || '';
}

/**
 * GET /api/pagos
 * Consulta n8n para obtener órdenes pendientes/en revisión y el pool SMS de Centinela.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: 'PIN inválido' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const res = await fetch(N8N_ADMIN_PAGOS_URL, {
      method: 'GET',
      headers: {
        'x-sifrina-secret': getN8nSecret(),
      },
      cache: 'no-store',
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      return NextResponse.json(
        {
          ok: false,
          error: `Error al consultar n8n (${res.status})`,
          detail: errorText,
        },
        { status: res.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const data = await res.json();

    return NextResponse.json(
      {
        ok: data?.ok ?? true,
        serverTime: data?.serverTime ?? new Date().toISOString(),
        orders: Array.isArray(data?.orders) ? data.orders : [],
        smsPool: Array.isArray(data?.smsPool) ? data.smsPool : [],
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        },
      }
    );
  } catch (error) {
    console.error('[API /pagos GET] Error consultando webhook n8n:', error);
    return NextResponse.json(
      { ok: false, error: 'Error de conexión con el servidor de conciliación n8n.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

/**
 * POST /api/pagos
 * Reenvía { action, phone, order_id, referencia } a n8n para conciliación manual.
 */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: 'PIN inválido' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const body = await request.json();
    const { action, phone, order_id, referencia } = body;

    if (!action || !order_id) {
      return NextResponse.json(
        { ok: false, error: 'Se requieren los campos "action" y "order_id".' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const res = await fetch(N8N_ADMIN_PAGOS_ACCION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sifrina-secret': getN8nSecret(),
      },
      body: JSON.stringify({
        action,
        phone: phone ?? '',
        order_id,
        referencia: referencia ?? '',
      }),
      cache: 'no-store',
    });

    const rawText = await res.text();
    let parsed: unknown;
    try {
      parsed = rawText ? JSON.parse(rawText) : { ok: res.ok };
    } catch {
      parsed = { ok: res.ok, message: rawText };
    }

    return NextResponse.json(parsed, {
      status: res.status,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      },
    });
  } catch (error) {
    console.error('[API /pagos POST] Error enviando acción a n8n:', error);
    return NextResponse.json(
      { ok: false, error: 'Error al enviar acción administrativa a n8n.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
