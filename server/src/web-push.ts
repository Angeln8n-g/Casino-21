import webpush from 'web-push';
import { supabase } from './supabase';
import dotenv from 'dotenv';

dotenv.config();

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || '';
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || '';
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:soporte@kasino21.com';

if (!vapidPublicKey || !vapidPrivateKey) {
  console.warn('Faltan claves VAPID en server/.env. Las notificaciones push no funcionarán correctamente.');
} else {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}

export interface PushPayload {
  type:
    | 'game_challenge'
    | 'challenge_response'
    | 'tournament_start'
    | 'tournament_match_invite'
    | 'friend_connected'
    | 'friend_waiting'
    | 'friend_request';
  title: string;
  body: string;
  data: {
    invitationId?: string;
    roomId?: string;
    senderId?: string;
    senderName?: string;
    expiresAt?: string;
    eventId?: string;
    eventTitle?: string;
    matchId?: string;
    roundName?: string;
    waitingSince?: string;
    timeoutSeconds?: number;
    isTournament?: boolean;
  };
}

export interface PushDeliveryResult {
  sent: number;
  totalSubscriptions: number;
  failed: number;
  cleaned: number;
  vapidConfigured: boolean;
}

/**
 * Devuelve cuántas suscripciones Web Push activas tiene registradas un usuario.
 */
export async function getUserPushSubscriptionCount(userId: string): Promise<number> {
  if (!userId) return 0;
  try {
    const { count, error } = await supabase
      .from('push_subscriptions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (error) {
      console.error(`Error consultando suscripciones push de ${userId}:`, error);
      return 0;
    }
    return count ?? 0;
  } catch (err) {
    console.error(`Excepción consultando suscripciones push de ${userId}:`, err);
    return 0;
  }
}

/**
 * Envía una notificación Push al usuario especificado.
 * Si alguna suscripción ha caducado (errores 404 o 410), se elimina automáticamente de la base de datos.
 * Retorna métricas reales de entrega para informar al remitente.
 */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<PushDeliveryResult> {
  if (!vapidPublicKey || !vapidPrivateKey) {
    console.warn('Ignorando envío push: Claves VAPID no configuradas.');
    return {
      sent: 0,
      totalSubscriptions: 0,
      failed: 0,
      cleaned: 0,
      vapidConfigured: false,
    };
  }

  try {
    // 1. Obtener todas las suscripciones activas del usuario desde Supabase
    const { data: subscriptions, error } = await supabase
      .from('push_subscriptions')
      .select('id, subscription')
      .eq('user_id', userId);

    if (error) {
      console.error(`Error al obtener suscripciones de push para usuario ${userId}:`, error);
      return {
        sent: 0,
        totalSubscriptions: 0,
        failed: 0,
        cleaned: 0,
        vapidConfigured: true,
      };
    }

    if (!subscriptions || subscriptions.length === 0) {
      return {
        sent: 0,
        totalSubscriptions: 0,
        failed: 0,
        cleaned: 0,
        vapidConfigured: true,
      };
    }

    console.log(`Enviando notificación push a ${subscriptions.length} dispositivo(s) del usuario ${userId}`);

    let sent = 0;
    let failed = 0;
    let cleaned = 0;

    // 2. Enviar la notificación en paralelo
    const promises = subscriptions.map(async (sub) => {
      try {
        const rawSub = sub.subscription as any;
        await webpush.sendNotification(rawSub, JSON.stringify(payload));
        sent += 1;
      } catch (err: any) {
        failed += 1;
        // Si el endpoint ha expirado, ya no es válido o las claves VAPID no coinciden, eliminar de la BD
        if (
          err.statusCode === 410 ||
          err.statusCode === 404 ||
          err.statusCode === 401 ||
          err.statusCode === 403
        ) {
          cleaned += 1;
          console.log(`Suscripción de push expirada o inválida (${err.statusCode}). Eliminando de la BD.`);
          const { error: deleteError } = await supabase
            .from('push_subscriptions')
            .delete()
            .eq('id', sub.id);
          if (deleteError) {
            console.error(`Error al eliminar suscripción de push obsoleta:`, deleteError);
          }
        } else {
          console.error(`Error enviando notificación push a suscripción ${sub.id}:`, err);
        }
      }
    });

    await Promise.all(promises);

    return {
      sent,
      totalSubscriptions: subscriptions.length,
      failed,
      cleaned,
      vapidConfigured: true,
    };
  } catch (err) {
    console.error(`Error general al enviar push al usuario ${userId}:`, err);
    return {
      sent: 0,
      totalSubscriptions: 0,
      failed: 0,
      cleaned: 0,
      vapidConfigured: true,
    };
  }
}
