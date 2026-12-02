import { supabase } from './supabase';

export function getBackendBaseUrl(): string {
  return (
    import.meta.env.VITE_SOCKET_URL ||
    (import.meta.env.PROD && typeof window !== 'undefined'
      ? window.location.origin
      : 'http://localhost:4000')
  );
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }
  return headers;
}

export async function joinTournamentEvent(eventId: string): Promise<{
  success: boolean;
  error?: string;
  new_pot?: number;
  participants_count?: number;
  should_start?: boolean;
  bracketStarted?: boolean;
  recreatedEventId?: string | null;
}> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/event/${eventId}/join`, {
      method: 'POST',
      headers: await getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'No se pudo completar la inscripción' };
    }
    window.dispatchEvent(new CustomEvent('coins_updated'));
    window.dispatchEvent(new CustomEvent('tournament_Refresh'));
    return { ...data, success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión con el servidor' };
  }
}

export async function leaveTournamentEvent(eventId: string): Promise<{
  success: boolean;
  error?: string;
  refunded_coins?: number;
  new_pot?: number;
}> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/event/${eventId}/leave`, {
      method: 'POST',
      headers: await getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'No se pudo cancelar la inscripción' };
    }
    window.dispatchEvent(new CustomEvent('coins_updated'));
    window.dispatchEvent(new CustomEvent('tournament_Refresh'));
    return { ...data, success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión con el servidor' };
  }
}

export async function checkInTournamentEvent(eventId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/event/${eventId}/check-in`, {
      method: 'POST',
      headers: await getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'No se pudo confirmar el Check-in' };
    }
    window.dispatchEvent(new CustomEvent('tournament_Refresh'));
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión con el servidor' };
  }
}

export async function claimTournamentWalkoverApi(matchId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/match/${matchId}/claim-walkover`, {
      method: 'POST',
      headers: await getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'Aún no se cumple el tiempo reglamentario' };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión al reclamar Walkover' };
  }
}

export interface InviteDeliveryInfo {
  pushSent: number;
  pushSubscriptions: number;
  socketOnline: boolean;
  inAppSaved: boolean;
  vapidConfigured?: boolean;
}

export interface InviteTournamentOpponentResponse {
  success: boolean;
  error?: string;
  retryAfterSeconds?: number;
  matchId?: string;
  eventId?: string;
  eventTitle?: string;
  roundName?: string;
  roomId?: string;
  opponentId?: string;
  opponentName?: string;
  delivered?: InviteDeliveryInfo;
}

export interface TournamentMatchContext {
  matchId: string;
  eventId: string;
  eventTitle: string;
  roundNumber: number;
  roundName: string;
  maxParticipants: number;
  roomId: string | null;
  status: string;
  bestOf: number;
  seriesGame: number;
  waitingPlayerId: string | null;
  waitingSince: string | null;
  timeoutSeconds: number;
  inviteCooldownSeconds: number;
  opponent: {
    id: string;
    username: string;
    avatar: string | null;
    isOnline: boolean;
    hasPushEnabled: boolean;
    pushSubscriptionsCount: number;
  } | null;
}

export function formatInviteDeliveryMessage(res: InviteTournamentOpponentResponse): string {
  const rival = res.opponentName || 'tu rival';
  const d = res.delivered;
  if (!d) return `🔔 Aviso enviado a ${rival}.`;

  if (d.pushSent > 0 && d.socketOnline) {
    return `🔔 Notificación Push enviada a ${rival} (${d.pushSent} disp.) + alerta en vivo.`;
  }
  if (d.pushSent > 0) {
    return `🔔 Notificación Push enviada a ${rival} (${d.pushSent} ${d.pushSent === 1 ? 'dispositivo' : 'dispositivos'}) y guardada en su bandeja.`;
  }
  if (d.socketOnline) {
    return `⚡ Alerta enviada en vivo a ${rival} (está conectado ahora, sin Push activo).`;
  }
  return `📨 Aviso guardado en la bandeja de ${rival} (aún no tiene notificaciones Push activadas).`;
}

export async function inviteTournamentOpponentApi(payload: {
  matchId?: string;
  opponentId?: string;
  roomId?: string;
  eventTitle?: string;
  senderName?: string;
  message?: string;
}): Promise<InviteTournamentOpponentResponse> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/invite-opponent`, {
      method: 'POST',
      headers: await getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return {
        success: false,
        error: data?.error || 'No se pudo enviar el aviso',
        retryAfterSeconds: typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
      };
    }
    return { ...data, success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de red al enviar el aviso' };
  }
}

export async function getTournamentMatchContextApi(params: {
  eventId?: string;
  roomId?: string;
  matchId?: string;
}): Promise<{ success: boolean; match: TournamentMatchContext | null; error?: string }> {
  try {
    const qs = new URLSearchParams();
    if (params.eventId) qs.set('eventId', params.eventId);
    if (params.roomId) qs.set('roomId', params.roomId);
    if (params.matchId) qs.set('matchId', params.matchId);

    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/my-match-context?${qs.toString()}`, {
      method: 'GET',
      headers: await getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, match: null, error: data?.error };
    }
    return { success: true, match: (data.match as TournamentMatchContext) || null };
  } catch (err: any) {
    return { success: false, match: null, error: err?.message };
  }
}

export async function adminStartTournamentApi(
  eventId: string,
  skipCheckInFilter = false
): Promise<{
  success: boolean;
  error?: string;
  matchesCount?: number;
  activePlayers?: number;
  cancelled?: boolean;
}> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/admin/${eventId}/start`, {
      method: 'POST',
      headers: await getAuthHeaders(),
      body: JSON.stringify({ skipCheckInFilter }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'Error al generar llaves del torneo' };
    }
    return { ...data, success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión con el servidor' };
  }
}

export async function adminResolveTournamentMatchApi(
  matchId: string,
  action: 'force_p1' | 'force_p2' | 'reset'
): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/admin/match/${matchId}/resolve`, {
      method: 'POST',
      headers: await getAuthHeaders(),
      body: JSON.stringify({ action }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'No se pudo resolver el partido' };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión con el servidor' };
  }
}

export async function adminKickTournamentPlayerApi(
  eventId: string,
  playerId: string
): Promise<{ success: boolean; error?: string; refunded_coins?: number }> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/tournament/admin/${eventId}/kick`, {
      method: 'POST',
      headers: await getAuthHeaders(),
      body: JSON.stringify({ playerId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'No se pudo retirar al jugador' };
    }
    return { ...data, success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Error de conexión con el servidor' };
  }
}
