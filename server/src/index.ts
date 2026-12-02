import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import { DefaultGameEngine } from './application/game-engine';
import {
  processTournamentAdvancement,
  handleTournamentFinal,
  notifyTournamentPlayers,
  startNoShowTimer,
  clearNoShowTimer,
  claimTournamentWalkover,
  verifyTournamentRoomParticipant,
  generateAndStartTournamentBracket,
  handlePlayerLeftTournamentWait,
  adminResolveTournamentMatch,
  processScheduledTournamentTick,
  notifyTournamentOpponent,
  getTournamentMatchContext,
} from './tournament-service';
import { CASH_PRIZES_ENABLED } from './domain/tournament';
import { GameState } from './domain/game-state';
import { Action } from './application/action-validator';
import dotenv from 'dotenv';
import { supabase } from './supabase';
import { BOT_USER_ID, BOT_NAMES, BOT_THINK_DELAY_MS, getBotAction } from './bot/bot-player';
import { requireAuth } from './middleware/auth';
import crypto from 'crypto';
import type { BotDifficulty } from './bot/bot-player';
import { Redis } from 'ioredis';
import { RoomStore, RingBuffer, ChatMessage, Room } from './room-store';
import { RoomLifecycleManager, getTurnToken } from './room-lifecycle';
import { startEventLoopWatchdog } from './watchdog';
import { MatchmakingStore, MatchmakingPlayer } from './matchmaking-store';
import { sendPushToUser, PushPayload } from './web-push';
import { initChampionshipTimers, handleChampionshipAdCompleted } from './championship-service';
import { requireAdmin, createChampionship, updateChampionship, forceCutChampionship, startFinalChampionship, pauseFinalChampionship, resumeFinalChampionship, cancelChampionship, getLeaderboard, disqualifyUser, getKycQueue, approveKyc, rejectKyc, forceMatchWinner, walkoverMatch, getAnalytics, remindPrizes } from './championship-admin-service';

dotenv.config();

const RULES_VERSION = 'agrupar-merge-2026-04-09';
const EXPOSE_RULES_VERSION = process.env.EXPOSE_RULES_VERSION === 'true';
const ALLOW_INSECURE_JWT_FALLBACK = process.env.ALLOW_INSECURE_JWT_FALLBACK === 'true';
const APP_ENV = process.env.NODE_ENV || 'development';
const startedAt = Date.now();

// Mapeo en memoria de usuarios online: userId -> Set de socketIds
const connectedUsers = new Map<string, Set<string>>();

const app = express();
app.set('trust proxy', 1);
const allowedOrigins = (process.env.CORS_ORIGINS || "http://localhost:3000,http://localhost:3001")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(express.json()); // Habilitar parsing de JSON
app.use(cors({ origin: allowedOrigins, methods: ["GET", "POST", "DELETE", "OPTIONS"] }));
const roomStore = new RoomStore();
const matchmakingStore = new MatchmakingStore();
const roomLifecycle = new RoomLifecycleManager();
const eventLoopWatchdog = startEventLoopWatchdog();

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    eventLoopLagMs: eventLoopWatchdog.getMetrics(),
    rooms: roomStore.getLocalStats(),
    timers: roomLifecycle.getTimerCounts(),
  });
});

if (EXPOSE_RULES_VERSION) {
  app.get('/rules_version', (_req, res) => {
    res.json({ rulesVersion: RULES_VERSION });
  });
}

// Endpoint para darse de baja / eliminar cuenta definitivamente (GDPR)
app.post('/api/user/delete-account', requireAuth, async (req, res) => {
  const userId = (req as any).user.id;
  try {
    const { error: rpcError } = await supabase.rpc('delete_user_account');
    if (rpcError) {
      // Fallback: desvincular partidas y eliminación admin directa
      await supabase.from('tournament_matches').update({ player1_id: null }).eq('player1_id', userId);
      await supabase.from('tournament_matches').update({ player2_id: null }).eq('player2_id', userId);
      await supabase.from('tournament_matches').update({ winner_id: null }).eq('winner_id', userId);
      await supabase.from('tournament_matches').update({ waiting_player_id: null }).eq('waiting_player_id', userId);
      await supabase.from('match_history').update({ winner_id: null }).eq('winner_id', userId);
      await supabase.from('matches').delete().or(`player1_id.eq.${userId},player2_id.eq.${userId}`);
      await supabase.from('profiles').delete().eq('id', userId);
      const { error: adminError } = await supabase.auth.admin.deleteUser(userId);
      if (adminError) {
        return res.status(500).json({ error: adminError.message });
      }
    }
    return res.json({ success: true, message: 'Cuenta dada de baja exitosamente' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Error al procesar la baja de usuario' });
  }
});

// Endpoint REST para responder desafíos (usado principalmente por el Service Worker y/o fallback cliente)
app.post('/api/challenge/respond', requireAuth, async (req, res) => {
  const { invitationId, action } = req.body;
  if (!invitationId || !['accepted', 'rejected'].includes(action)) {
    return res.status(400).json({ error: 'Parámetros inválidos' });
  }

  const currentUser = (req as any).user;

  try {
    // 1. Obtener la invitación para validar y conseguir sender_id, receiver_id, room_id y usernames
    const { data: invitation, error: getError } = await supabase
      .from('game_invitations')
      .select(`
        id, 
        sender_id, 
        receiver_id, 
        room_id, 
        status, 
        sender:profiles!game_invitations_sender_id_fkey(username), 
        receiver:profiles!game_invitations_receiver_id_fkey(username)
      `)
      .eq('id', invitationId)
      .single();

    if (getError || !invitation) {
      console.error('Error al obtener invitación para responder via REST:', getError);
      return res.status(404).json({ error: 'Invitación no encontrada' });
    }

    if (invitation.receiver_id !== currentUser.id) {
      return res.status(403).json({ error: 'Forbidden: No eres el destinatario de este reto' });
    }

    if (invitation.status !== 'pending') {
      return res.status(400).json({ error: 'La invitación ya no está pendiente' });
    }

    // 2. Actualizar la invitación en la base de datos
    const { error: updateError } = await supabase
      .from('game_invitations')
      .update({ status: action, responded_at: new Date().toISOString() })
      .eq('id', invitationId);

    if (updateError) {
      console.error('Error al actualizar invitación via REST:', updateError);
      return res.status(500).json({ error: 'Error al actualizar estado en la base de datos' });
    }

    const senderId = invitation.sender_id;
    const receiverId = invitation.receiver_id;
    const senderName = (invitation as any).sender?.username || 'Un jugador';
    const receiverName = (invitation as any).receiver?.username || 'Tu amigo';
    const roomId = invitation.room_id;

    // 3. Acciones colaterales según la acción
    if (action === 'rejected' && roomId) {
      // Cerrar la sala del desafío
      await closeRoom(roomId, 'challenge_rejected');
      
      // Notificar al emisor
      const isSenderOnline = connectedUsers.has(senderId) && (connectedUsers.get(senderId)?.size || 0) > 0;
      if (isSenderOnline) {
        const senderSockets = connectedUsers.get(senderId);
        if (senderSockets) {
          for (const socketId of senderSockets) {
            io.to(socketId).emit('challenge_rejected', { invitationId });
          }
        }
      } else {
        // Enviar push de respuesta (Rechazado)
        await sendPushToUser(senderId, {
          type: 'challenge_response',
          title: '❌ Desafío Rechazado',
          body: `${receiverName} ha rechazado tu invitación a jugar.`,
          data: {
            invitationId,
            roomId,
            senderId: receiverId
          }
        });
      }
    } else if (action === 'accepted' && roomId) {
      // Notificar al emisor
      const isSenderOnline = connectedUsers.has(senderId) && (connectedUsers.get(senderId)?.size || 0) > 0;
      if (isSenderOnline) {
        const senderSockets = connectedUsers.get(senderId);
        if (senderSockets) {
          for (const socketId of senderSockets) {
            io.to(socketId).emit('challenge_accepted', { invitationId, roomId });
          }
        }
      } else {
        // Enviar push de respuesta (Aceptado)
        await sendPushToUser(senderId, {
          type: 'challenge_response',
          title: '✅ Desafío Aceptado',
          body: `${receiverName} ha aceptado tu invitación a jugar. ¡Prepárate!`,
          data: {
            invitationId,
            roomId,
            senderId: receiverId
          }
        });
      }
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Error procesando respuesta a invitación via REST:', err);
    return res.status(500).json({ error: 'Error interno de servidor' });
  }
});

// ── Endpoint REST: Notificar inicio de torneo a todos los inscritos ────────
app.post('/api/tournament/notify-start', requireAuth, async (req, res) => {
  const { eventId } = req.body;
  if (!eventId) {
    return res.status(400).json({ error: 'eventId es requerido' });
  }

  const currentUser = (req as any).user;

  try {
    // Verificar si el usuario es administrador en la base de datos
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('is_admin')
      .eq('id', currentUser.id)
      .single();

    if (profileError || !profile || !profile.is_admin) {
      return res.status(403).json({ error: 'Forbidden: Requiere rol de administrador' });
    }

    // 1. Obtener título del evento
    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('title')
      .eq('id', eventId)
      .single();

    if (eventError || !event) {
      console.error('Error al obtener evento para notificación de torneo:', eventError);
      return res.status(404).json({ error: 'Evento no encontrado' });
    }

    // 2. Obtener todos los inscritos
    const { data: entries, error: entriesError } = await supabase
      .from('event_entries')
      .select('player_id')
      .eq('event_id', eventId);

    if (entriesError || !entries || entries.length === 0) {
      console.log(`[Torneo Push] No se encontraron inscritos para evento ${eventId}`);
      return res.status(200).json({ success: true, notified: 0 });
    }

    const uniquePlayerIds = [...new Set(entries.map(e => e.player_id))];
    console.log(`[Torneo Push] Enviando notificación de inicio a ${uniquePlayerIds.length} jugadores para "${event.title}"`);

    // 3. Enviar push a cada inscrito en paralelo
    const pushPromises = uniquePlayerIds.map(playerId =>
      sendPushToUser(playerId, {
        type: 'tournament_start',
        title: '🏆 ¡Torneo Iniciado!',
        body: `¡El torneo "${event.title}" ha comenzado! Entra para jugar tu partida.`,
        data: {
          eventId,
          isTournament: true
        }
      })
    );

    await Promise.all(pushPromises);

    // 4. También emitir via sockets a los que estén online
    for (const playerId of uniquePlayerIds) {
      const sockets = connectedUsers.get(playerId);
      if (sockets && sockets.size > 0) {
        for (const socketId of sockets) {
          io.to(socketId).emit('tournament_started', { eventId, eventTitle: event.title });
        }
      }
    }

    return res.status(200).json({ success: true, notified: uniquePlayerIds.length });
  } catch (err) {
    console.error('Error al enviar notificaciones de inicio de torneo:', err);
    return res.status(500).json({ error: 'Error interno de servidor' });
  }
});

// ── Endpoint REST: Notificar a oponente de torneo via Push + Socket + Bandeja ──
app.post('/api/tournament/invite-opponent', requireAuth, async (req, res) => {
  const { matchId, opponentId, roomId, message } = req.body || {};
  if (!matchId && !roomId) {
    return res.status(400).json({ error: 'matchId o roomId es requerido' });
  }

  const currentUser = (req as any).user;

  try {
    const result = await notifyTournamentOpponent(io, roomStore, connectedUsers, {
      requesterId: currentUser.id,
      matchId: typeof matchId === 'string' ? matchId : undefined,
      roomId: typeof roomId === 'string' ? roomId : undefined,
      opponentId: typeof opponentId === 'string' ? opponentId : undefined,
      customMessage: typeof message === 'string' ? message : undefined,
    });

    if (!result.success) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error,
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    return res.status(200).json({
      success: true,
      method: result.delivered?.pushSent ? 'push' : result.delivered?.socketOnline ? 'socket' : 'in_app',
      matchId: result.matchId,
      eventId: result.eventId,
      eventTitle: result.eventTitle,
      roundName: result.roundName,
      roomId: result.roomId,
      opponentId: result.opponentId,
      opponentName: result.opponentName,
      retryAfterSeconds: result.retryAfterSeconds,
      delivered: result.delivered,
    });
  } catch (err) {
    console.error('Error al enviar notificación de torneo al oponente:', err);
    return res.status(500).json({ error: 'Error interno de servidor' });
  }
});

// ── Endpoint REST: Contexto del cruce activo del participante (estado rival + push + cooldown) ──
app.get('/api/tournament/my-match-context', requireAuth, async (req, res) => {
  const currentUser = (req as any).user;
  const eventId = typeof req.query.eventId === 'string' ? req.query.eventId : undefined;
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId : undefined;
  const matchId = typeof req.query.matchId === 'string' ? req.query.matchId : undefined;

  if (!eventId && !roomId && !matchId) {
    return res.status(400).json({ error: 'Se requiere eventId, roomId o matchId' });
  }

  try {
    const context = await getTournamentMatchContext(connectedUsers, currentUser.id, {
      eventId,
      roomId,
      matchId,
    });
    return res.status(200).json({ success: true, match: context });
  } catch (err: any) {
    console.error('Error consultando contexto de cruce de torneo:', err);
    return res.status(500).json({ error: err?.message || 'Error interno de servidor' });
  }
});

// ── Endpoint REST: Reclamar victoria por walkover en torneo ────────────────
app.post('/api/tournament/match/:matchId/claim-walkover', requireAuth, async (req, res) => {
  const matchId = Array.isArray(req.params.matchId) ? req.params.matchId[0] : req.params.matchId;
  const currentUser = (req as any).user;
  if (!matchId) return res.status(400).json({ error: 'matchId es requerido' });

  try {
    const result = await claimTournamentWalkover(io, roomStore, matchId, currentUser.id);
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    return res.status(200).json(result);
  } catch (err: any) {
    console.error('Error al reclamar walkover:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

// ── Endpoint REST: Check-in a evento/torneo ───────────────────────────────
app.post('/api/tournament/event/:eventId/check-in', requireAuth, async (req, res) => {
  const eventId = Array.isArray(req.params.eventId) ? req.params.eventId[0] : req.params.eventId;
  const currentUser = (req as any).user;
  if (!eventId) return res.status(400).json({ error: 'eventId es requerido' });

  try {
    const { data, error } = await supabase.rpc('check_in_to_event', {
      p_event_id: eventId,
      p_player_id: currentUser.id
    });
    if (error) throw error;
    if (!data?.success) {
      return res.status(400).json({ error: data?.error });
    }
    io.emit('tournament_list_updated', { eventId });
    return res.status(200).json(data);
  } catch (err: any) {
    console.error('Error en check-in de torneo:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

// ── Endpoint REST: Inscripción atómica a torneo (Sit & Go y Programados) ────
app.post('/api/tournament/event/:eventId/join', requireAuth, async (req, res) => {
  const eventId = Array.isArray(req.params.eventId) ? req.params.eventId[0] : req.params.eventId;
  const currentUser = (req as any).user;
  if (!eventId) return res.status(400).json({ error: 'eventId es requerido' });

  try {
    let rpcResult = await supabase.rpc('join_tournament_v3', {
      p_event_id: eventId,
      p_player_id: currentUser.id,
    });

    // Fallback seguro a join_event si la migración v3 aún no ha sido ejecutada
    if (rpcResult.error && (rpcResult.error.code === 'PGRST202' || String(rpcResult.error.message || '').includes('join_tournament_v3'))) {
      rpcResult = await supabase.rpc('join_event', {
        event_id_param: eventId,
        player_id_param: currentUser.id,
      });
    }

    if (rpcResult.error) throw rpcResult.error;
    const data = rpcResult.data;

    if (!data?.success) {
      return res.status(400).json({ error: data?.error || 'No se pudo completar la inscripción' });
    }

    io.emit('tournament_list_updated', { eventId });

    if (data?.should_start === true) {
      const startResult = await generateAndStartTournamentBracket(io, roomStore, eventId, {
        triggeredBy: 'auto_sit_and_go',
      });
      return res.status(200).json({
        ...data,
        bracketStarted: startResult.success,
        recreatedEventId: startResult.recreatedEventId || null,
      });
    }

    return res.status(200).json(data);
  } catch (err: any) {
    console.error('Error al inscribirse al torneo:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

// ── Endpoint REST: Cancelar inscripción a torneo con reembolso ──────────────
app.post('/api/tournament/event/:eventId/leave', requireAuth, async (req, res) => {
  const eventId = Array.isArray(req.params.eventId) ? req.params.eventId[0] : req.params.eventId;
  const currentUser = (req as any).user;
  if (!eventId) return res.status(400).json({ error: 'eventId es requerido' });

  try {
    const { data, error } = await supabase.rpc('leave_tournament_v3', {
      p_event_id: eventId,
      p_player_id: currentUser.id,
    });
    if (error) throw error;
    if (!data?.success) {
      return res.status(400).json({ error: data?.error || 'No se pudo cancelar la inscripción' });
    }

    io.emit('tournament_list_updated', { eventId });
    return res.status(200).json(data);
  } catch (err: any) {
    console.error('Error al cancelar inscripción de torneo:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

// ── Endpoint REST Admin: Generar llaves e iniciar torneo ────────────────────
app.post('/api/tournament/admin/:eventId/start', requireAuth, requireAdmin, async (req, res) => {
  const eventId = Array.isArray(req.params.eventId) ? req.params.eventId[0] : req.params.eventId;
  if (!eventId) return res.status(400).json({ error: 'eventId es requerido' });

  try {
    const result = await generateAndStartTournamentBracket(io, roomStore, eventId, {
      triggeredBy: 'admin',
      skipCheckInFilter: Boolean(req.body?.skipCheckInFilter),
    });
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    return res.status(200).json(result);
  } catch (err: any) {
    console.error('Error admin al iniciar torneo:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

// ── Endpoint REST Admin: Resolver o reiniciar partido de torneo ─────────────
app.post('/api/tournament/admin/match/:matchId/resolve', requireAuth, requireAdmin, async (req, res) => {
  const matchId = Array.isArray(req.params.matchId) ? req.params.matchId[0] : req.params.matchId;
  const action = req.body?.action;
  if (!matchId || !['force_p1', 'force_p2', 'reset'].includes(action)) {
    return res.status(400).json({ error: 'matchId y una acción válida (force_p1, force_p2, reset) son requeridos' });
  }

  try {
    const result = await adminResolveTournamentMatch(io, roomStore, matchId, action);
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    io.emit('tournament_list_updated', {});
    return res.status(200).json(result);
  } catch (err: any) {
    console.error('Error admin resolviendo partido de torneo:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

// ── Endpoint REST Admin: Expulsar inscrito con reembolso ────────────────────
app.post('/api/tournament/admin/:eventId/kick', requireAuth, requireAdmin, async (req, res) => {
  const eventId = Array.isArray(req.params.eventId) ? req.params.eventId[0] : req.params.eventId;
  const playerId = req.body?.playerId;
  if (!eventId || typeof playerId !== 'string') {
    return res.status(400).json({ error: 'eventId y playerId son requeridos' });
  }

  try {
    const { data, error } = await supabase.rpc('leave_tournament_v3', {
      p_event_id: eventId,
      p_player_id: playerId,
    });
    if (error) throw error;
    if (!data?.success) {
      return res.status(400).json({ error: data?.error || 'No se pudo retirar al jugador' });
    }
    io.emit('tournament_list_updated', { eventId });
    return res.status(200).json(data);
  } catch (err: any) {
    console.error('Error admin retirando jugador de torneo:', err);
    return res.status(500).json({ error: err.message || 'Error interno del servidor' });
  }
});

const httpServer = createServer(app);

let io: Server;

const REDIS_URL = (process.env.REDIS_URL && process.env.REDIS_URL.trim() !== '') ? process.env.REDIS_URL.trim() : null;

if (process.env.USE_REDIS_ADAPTER === 'true' && REDIS_URL) {
  const { createAdapter } = require('@socket.io/redis-adapter');
  const { Redis } = require('ioredis');
  const pubClient = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true, enableOfflineQueue: false });
  pubClient.on('error', (err: any) => console.warn('[Socket.io Redis Pub]', err.message));
  const subClient = pubClient.duplicate();
  subClient.on('error', (err: any) => console.warn('[Socket.io Redis Sub]', err.message));
  io = new Server(httpServer, {
    cors: { origin: allowedOrigins, methods: ["GET", "POST"] },
    adapter: createAdapter(pubClient, subClient),
    maxHttpBufferSize: 1e5,
    pingInterval: 25000,
    pingTimeout: 20000,
  });
} else {
  io = new Server(httpServer, {
    cors: { origin: allowedOrigins, methods: ["GET", "POST"] },
    maxHttpBufferSize: 1e5,
    pingInterval: 25000,
    pingTimeout: 20000,
  });
}

function extractUserIdFromTokenPayload(payload: any): string | null {
  if (!payload || typeof payload !== 'object') return null;
  return payload.sub || payload.user_id || payload.id || null;
}

io.use(async (socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) {
    console.error('Intento de conexión sin token');
    return next(new Error('Authentication error: Token missing'));
  }

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);
    
    if (error || !user) {
      throw error || new Error("User not found via token");
    }

    (socket as any).user = user;
    (socket as any).userId = user.id;
    next();
  } catch (err: any) {
    console.error('Error verificando token:', err.message);
    if (!ALLOW_INSECURE_JWT_FALLBACK) {
      return next(new Error('Authentication error: Invalid token'));
    }

    try {
      const decodedUnverified = jwt.decode(token);
      const normalizedDecoded = (decodedUnverified && typeof decodedUnverified === 'object')
        ? decodedUnverified
        : { sub: `guest-${Math.random().toString(36).substring(2, 8)}` };
      (socket as any).user = normalizedDecoded;
      (socket as any).userId = extractUserIdFromTokenPayload(normalizedDecoded);
      console.warn('Conexión aceptada sin verificación estricta de firma JWT');
      next();
    } catch (e) {
      next(new Error('Authentication error: Invalid token format'));
    }
  }
});

const socketToRoomMap = new Map<string, string>();
const rematchRequests = new Map<string, Set<string>>();
const SCORING_TIMEOUT_MS = 60_000;          // 1 minuto para PvP en fase scoring
const BOT_SCORING_TIMEOUT_MS = 180_000;     // 3 minutos máximo en scoring para salas Bot
const BOT_DISCONNECT_GRACE_MS = 90_000;     // 90s de gracia al desconectarse en sala Bot
const MAX_BOT_AFK_TIMEOUTS = 3;             // 3 timeouts consecutivos (90s AFK) cierran sala Bot
const BOT_ROOM_IDLE_SWEEP_MS = 20 * 60_000; // 20 min inactividad en sala Bot
const COMPLETED_ROOM_SWEEP_MS = 10 * 60_000; // 10 min tras finalizar partida
const UNSTARTED_ROOM_SWEEP_MS = 15 * 60_000; // 15 min sala lobby sin iniciar

let joinPub: Redis | null = null;
let joinSub: Redis | null = null;

if (REDIS_URL) {
  try {
    joinPub = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true, enableOfflineQueue: false });
    joinPub.on('error', (err) => console.warn('[joinPub Redis Error]', err.message));

    joinSub = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true, enableOfflineQueue: false });
    joinSub.on('error', (err) => console.warn('[joinSub Redis Error]', err.message));

    joinSub.connect().then(() => {
      joinSub?.subscribe('cs21:join-room', (err) => {
        if (err) console.warn('[joinSub subscribe warning]', err.message);
      });
      joinSub?.on('message', (channel, message) => {
        if (channel === 'cs21:join-room') {
          try {
            const { socketId, roomId } = JSON.parse(message);
            const socket = io.sockets.sockets.get(socketId);
            if (socket) {
              socket.join(roomId);
              socketToRoomMap.set(socket.id, roomId);
            }
          } catch {}
        }
      });
    }).catch(() => {});

    joinPub.connect().catch(() => {});
  } catch (err: any) {
    console.warn('[Redis joinPub/joinSub] No disponible:', err.message);
  }
}

function joinSocketToRoom(socketId: string, roomId: string) {
  const socket = io.sockets.sockets.get(socketId);
  if (socket) {
    socket.join(roomId);
    socketToRoomMap.set(socket.id, roomId);
  }
  if (joinPub) {
    joinPub.publish('cs21:join-room', JSON.stringify({ socketId, roomId })).catch(() => {});
  }
}

const actionTimestamps = new Map<string, number>();
const RATE_LIMIT_MS = 500;

function isRateLimited(socketId: string): boolean {
  const lastAction = actionTimestamps.get(socketId);
  const now = Date.now();
  if (lastAction && (now - lastAction) < RATE_LIMIT_MS) return true;
  actionTimestamps.set(socketId, now);
  return false;
}

const TURN_TIME_LIMIT_MS = 30000;

async function persistRoom(roomId: string, room: Room): Promise<void> {
  await roomStore.set(roomId, room);
}

async function closeRoom(roomId: string, reason: string = 'room_closed') {
  roomLifecycle.clearAllTimers(roomId);
  rematchRequests.delete(roomId);

  const room = await roomStore.get(roomId);
  if (!room) return;

  room.players.forEach(p => {
    if (p.socketId && p.socketId !== 'bot') {
      socketToRoomMap.delete(p.socketId);
    }
  });
  room.spectators.forEach(s => {
    if (s.socketId) {
      socketToRoomMap.delete(s.socketId);
    }
  });
  io.to(roomId).emit('room_closed', { roomId, reason });
  io.in(roomId).socketsLeave(roomId);
  await roomStore.delete(roomId);
  console.log(`Sala ${roomId} cerrada. Motivo: ${reason}`);
}

async function closeExistingUserBotRooms(targetUserId: string, excludeRoomId?: string): Promise<void> {
  if (!targetUserId) return;
  const toClose: string[] = [];
  for (const [existingRoomId, existingRoom] of roomStore.getLocalEntries().entries()) {
    if (existingRoomId === excludeRoomId) continue;
    if (
      existingRoom.isBot &&
      existingRoom.players.some(p => p.userId === targetUserId || p.playerId === targetUserId)
    ) {
      toClose.push(existingRoomId);
    }
  }

  for (const oldRoomId of toClose) {
    await roomLifecycle.withRoomLock(oldRoomId, async () => {
      await closeRoom(oldRoomId, 'replaced_by_new_bot_room');
    });
  }
}

async function handlePostStateTransition(roomId: string, room: Room): Promise<void> {
  if (!room.state) return;

  if (room.state.phase === 'completed') {
    roomLifecycle.clearAllTimers(roomId);
    await persistRoom(roomId, room);
    broadcastGameState(roomId, room);
    saveMatchResult(roomId, room);
    return;
  }

  if (room.state.phase === 'scoring') {
    roomLifecycle.clearTimer('turn', roomId);
    roomLifecycle.clearTimer('bot', roomId);
    await persistRoom(roomId, room);
    broadcastGameState(roomId, room);
    startScoringTimer(roomId, room);
    scheduleBotTurnIfNeeded(roomId, room);
    return;
  }

  // phase === 'playing'
  roomLifecycle.clearTimer('scoring', roomId);
  roomLifecycle.clearTimer('bot', roomId);
  await startTurnTimer(roomId, room);
  broadcastGameState(roomId, room);
  scheduleBotTurnIfNeeded(roomId, room);
}

/**
 * Executes an automated turn (Bot AI or Human Timeout) with multi-level recovery:
 * 1. Primary action (getBotAction or getTimeoutAction)
 * 2. Fallback to getTimeoutAction (when primary was bot AI)
 * 3. Fallback to first valid action from getValidActions
 * 4. If every candidate fails (corrupted/impossible state), cleanly closes bot rooms instead of freezing.
 */
async function executeAutomatedTurn(
  roomId: string,
  room: Room,
  playerId: string,
  source: 'bot' | 'timeout'
): Promise<boolean> {
  if (!room.state || room.state.phase !== 'playing') return false;

  const difficulty: BotDifficulty = room.botDifficulty || 'easy';
  const attempted = new Set<string>();
  const actionKey = (a: Action) => JSON.stringify(a);

  const tryPlay = (candidate: Action | null | undefined, label: string): boolean => {
    if (!candidate) return false;
    const key = actionKey(candidate);
    if (attempted.has(key)) return false;
    attempted.add(key);

    try {
      const result = room.engine.playCard(room.state!, candidate);
      if (result.success && result.value) {
        room.state = result.value;
        return true;
      }
      console.warn(
        `[AutoTurn:${source}] Acción rechazada (${label}, type=${candidate.type}) en sala ${roomId}: ${(result as any).error}`
      );
    } catch (err) {
      console.error(`[AutoTurn:${source}] Excepción aplicando acción (${label}) en sala ${roomId}:`, err);
    }
    return false;
  };

  let played = false;

  try {
    const primaryAction =
      source === 'bot'
        ? getBotAction(room.engine, room.state, playerId, difficulty)
        : room.engine.getTimeoutAction(room.state, playerId);
    played = tryPlay(primaryAction, source === 'bot' ? `bot:${difficulty}` : 'timeout');
  } catch (err) {
    console.error(`[AutoTurn:${source}] Excepción generando acción primaria en sala ${roomId}:`, err);
  }

  if (!played && source === 'bot') {
    try {
      const timeoutFallback = room.engine.getTimeoutAction(room.state, playerId);
      played = tryPlay(timeoutFallback, 'timeout-fallback');
    } catch (err) {
      console.error(`[AutoTurn:${source}] Excepción en timeout-fallback para sala ${roomId}:`, err);
    }
  }

  if (!played) {
    try {
      const candidates = room.engine.getValidActions(room.state, playerId);
      for (const candidate of candidates) {
        if (tryPlay(candidate, 'valid-actions-fallback')) {
          played = true;
          break;
        }
      }
    } catch (err) {
      console.error(`[AutoTurn:${source}] Excepción en getValidActions fallback para sala ${roomId}:`, err);
    }
  }

  if (played) {
    await handlePostStateTransition(roomId, room);
    return true;
  }

  console.error(
    `[AutoTurn:${source}] CRÍTICO: No se pudo recuperar turno en sala ${roomId} (isBot=${!!room.isBot}, player=${playerId}, board=${room.state.board.cards.length}, formations=${room.state.board.formations.length}).`
  );
  if (room.isBot) {
    await closeRoom(roomId, 'bot_turn_recovery_failed');
  } else {
    roomLifecycle.clearTimer('turn', roomId);
  }
  return false;
}

async function resumeBotRoomIfPaused(roomId: string, room: Room): Promise<void> {
  if (!room.isBot || !room.pausedDueToDisconnect) return;

  roomLifecycle.clearTimer('botDisconnect', roomId);
  room.pausedDueToDisconnect = false;
  room.disconnectedAt = undefined;
  await persistRoom(roomId, room);
  console.log(`[BotRoom] Sala ${roomId} reanudada tras reconexión del jugador.`);

  if (!room.state) return;
  if (room.state.phase === 'playing') {
    await startTurnTimer(roomId, room);
    scheduleBotTurnIfNeeded(roomId, room);
  } else if (room.state.phase === 'scoring') {
    startScoringTimer(roomId, room);
    scheduleBotTurnIfNeeded(roomId, room);
  }
}

async function scheduleBotTurnIfNeeded(roomId: string, room: Room) {
  if (!room.isBot || !room.state || room.pausedDueToDisconnect) {
    roomLifecycle.clearTimer('bot', roomId);
    return;
  }

  const expectedToken = getTurnToken(room.state);

  if (room.state.phase === 'scoring') {
    const alreadyReady = (room.state.readyForNextRound ?? []).includes(BOT_USER_ID);
    if (alreadyReady) return;

    roomLifecycle.scheduleTimer('bot', roomId, BOT_THINK_DELAY_MS * 2, async () => {
      await roomLifecycle.withRoomLock(roomId, async () => {
        const currentRoom = await roomStore.get(roomId);
        if (!currentRoom || !currentRoom.state || currentRoom.pausedDueToDisconnect) return;
        if (currentRoom.state.phase !== 'scoring') return;
        if (getTurnToken(currentRoom.state) !== expectedToken) return;

        const result = currentRoom.engine.markPlayerReady(currentRoom.state, BOT_USER_ID);
        if (result.success && result.value) {
          currentRoom.state = result.value;
          if (currentRoom.state.phase === 'scoring') {
            await persistRoom(roomId, currentRoom);
            broadcastGameState(roomId, currentRoom);
          } else {
            await handlePostStateTransition(roomId, currentRoom);
          }
        }
      });
    });
    return;
  }

  if (room.state.phase !== 'playing') {
    roomLifecycle.clearTimer('bot', roomId);
    return;
  }

  const currentPlayer = room.state.players[room.state.currentTurnPlayerIndex];
  if (currentPlayer && currentPlayer.id === BOT_USER_ID) {
    roomLifecycle.scheduleTimer('bot', roomId, BOT_THINK_DELAY_MS, async () => {
      await roomLifecycle.withRoomLock(roomId, async () => {
        const currentRoom = await roomStore.get(roomId);
        if (!currentRoom || !currentRoom.state || currentRoom.pausedDueToDisconnect) return;
        if (currentRoom.state.phase !== 'playing') return;
        if (getTurnToken(currentRoom.state) !== expectedToken) return;

        const activePlayer = currentRoom.state.players[currentRoom.state.currentTurnPlayerIndex];
        if (!activePlayer || activePlayer.id !== BOT_USER_ID) return;

        await executeAutomatedTurn(roomId, currentRoom, BOT_USER_ID, 'bot');
      });
    });
  } else {
    roomLifecycle.clearTimer('bot', roomId);
  }
}

// ─── Matchmaking Queue (Redis-backed) ───
setInterval(async () => {
  const locked = await matchmakingStore.tryAcquireLock();
  if (!locked) return;

  try {
    const players = await matchmakingStore.getAllPlayers();
    if (players.length < 2) return;

    players.sort((a, b) => a.joinedAt - b.joinedAt);
    const matched = new Set<string>();

    for (let i = 0; i < players.length; i++) {
      const p1 = players[i];
      if (matched.has(p1.userId)) continue;

      const waitTimeP1 = Date.now() - p1.joinedAt;
      const toleranceP1 = 50 + Math.min(Math.floor(waitTimeP1 / 5000) * 50, 500);

      for (let j = i + 1; j < players.length; j++) {
        const p2 = players[j];
        if (matched.has(p2.userId)) continue;

        const waitTimeP2 = Date.now() - p2.joinedAt;
        const toleranceP2 = 50 + Math.min(Math.floor(waitTimeP2 / 5000) * 50, 500);

        const eloDiff = Math.abs(p1.elo - p2.elo);

        if (eloDiff <= Math.max(toleranceP1, toleranceP2)) {
          matched.add(p1.userId);
          matched.add(p2.userId);

          const roomId = crypto.randomBytes(3).toString('hex').toUpperCase();
          const room: Room = {
            engine: new DefaultGameEngine(),
            state: null,
            players: [
              { socketId: p1.socketId, playerId: p1.userId, name: p1.name, userId: p1.userId },
              { socketId: p2.socketId, playerId: p2.userId, name: p2.name, userId: p2.userId }
            ],
            spectators: [],
            maxPlayers: 2,
            chatHistory: new RingBuffer<ChatMessage>(100)
          };

          await persistRoom(roomId, room);

          joinSocketToRoom(p1.socketId, roomId);
          joinSocketToRoom(p2.socketId, roomId);

          console.log(`¡Matchmaking exitoso! ${p1.name} (${p1.elo}) vs ${p2.name} (${p2.elo}) -> Sala ${roomId}`);

          const matchFoundPayload = {
            roomId,
            players: [
              { id: p1.userId, name: p1.name, elo: p1.elo },
              { id: p2.userId, name: p2.name, elo: p2.elo }
            ]
          };

          io.to(p1.socketId).emit('match_found', matchFoundPayload);
          io.to(p2.socketId).emit('match_found', matchFoundPayload);

          setTimeout(async () => {
            const room = await roomStore.get(roomId);
            if (!room) return;
            const result = room.engine.startNewGame('1v1', [p1.name, p2.name]);
            if (result.success && result.value) {
              room.state = result.value;
              room.state.players.forEach((p, index) => {
                (p as any).id = room.players[index].userId;
              });
              await persistRoom(roomId, room);
              startTurnTimer(roomId, room);
              broadcastGameState(roomId, room);
            }
          }, 3000);

          break;
        }
      }
    }

    if (matched.size > 0) {
      await matchmakingStore.removePlayers(Array.from(matched));
    }
  } finally {
    await matchmakingStore.releaseLock();
  }
}, 3000);
// ─── FIN Matchmaking Queue ───

function getUserRoomId(userId: string): string | null {
  const userSockets = connectedUsers.get(userId);
  if (userSockets) {
    for (const sId of userSockets) {
      const rId = socketToRoomMap.get(sId);
      if (rId) return rId;
    }
  }
  return null;
}

async function getUserActiveRoom(userId: string): Promise<{ roomId: string; room: Room } | null> {
  if (!userId) return null;
  const localEntries = roomStore.getLocalEntries();
  for (const [roomId, room] of localEntries.entries()) {
    if (room.state && room.state.phase !== 'completed') {
      if (room.players.some(p => p.userId === userId || p.playerId === userId)) {
        return { roomId, room };
      }
    }
  }
  return null;
}


async function getAcceptedFriends(userId: string): Promise<string[]> {
  try {
    const { data: friendships, error } = await supabase
      .from('friend_requests')
      .select('sender_id, receiver_id')
      .eq('status', 'accepted')
      .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`);

    if (error || !friendships) return [];

    const friendIds = friendships.map(f => f.sender_id === userId ? f.receiver_id : f.sender_id);
    return [...new Set(friendIds)];
  } catch (err) {
    console.error('Error fetching accepted friends:', err);
    return [];
  }
}

async function getProfilesByIds(userIds: string[]): Promise<Record<string, { username: string }>> {
  if (userIds.length === 0) return {};
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, username')
      .in('id', userIds);
    if (error || !data) return {};
    const res: Record<string, { username: string }> = {};
    for (const p of data) {
      res[p.id] = { username: p.username || 'Amigo' };
    }
    return res;
  } catch {
    return {};
  }
}

io.on('connection', async (socket) => {
  const userId = (socket as any).userId || (socket as any).user?.sub;
  console.log(`Usuario autenticado conectado: ${socket.id} (User: ${userId})`);

  if (userId) {
    socket.join(`user:${userId}`);
    const userSockets = connectedUsers.get(userId) || new Set<string>();
    const isNew = userSockets.size === 0;
    userSockets.add(socket.id);
    connectedUsers.set(userId, userSockets);
    if (isNew) {
      io.emit('online_count', { count: connectedUsers.size });
    }

    // Al conectar, obtener información de amigos online y su estado (lobby vs partida)
    try {
      const friendIds = await getAcceptedFriends(userId);
      const onlineFriendIds = friendIds.filter(fId => {
        const s = connectedUsers.get(fId);
        return s && s.size > 0;
      });

      if (onlineFriendIds.length > 0) {
        const profilesMap = await getProfilesByIds(onlineFriendIds);
        const onlineFriends = onlineFriendIds.map(fId => {
          const roomId = getUserRoomId(fId);
          return {
            id: fId,
            username: profilesMap[fId]?.username || 'Amigo',
            status: roomId ? ('in_match' as const) : ('online' as const),
            roomId: roomId || undefined,
          };
        });

        socket.emit('online_friends_summary', { friends: onlineFriends });
      }
    } catch (err) {
      console.error('Error procesando resumen de amigos online:', err);
    }
  }

  // Enviar conteo inicial de activos al conectar
  socket.emit('online_count', { count: connectedUsers.size });

  // Permitir al cliente solicitar el conteo bajo demanda
  socket.on('request_online_count', () => {
    socket.emit('online_count', { count: connectedUsers.size });
  });

  async function sendFriendNotice(
    targetUserId: string,
    config: {
      notifType: 'friend_connected' | 'friend_waiting';
      socketEvent: 'friend_just_connected' | 'friend_waiting_for_you';
      ackEvent: 'friend_connected_sent' | 'friend_waiting_sent';
      pushTitle: string;
      buildBody: (senderName: string) => string;
      buildDbContent: (senderName: string) => string;
    }
  ) {
    const senderId = (socket as any).userId || (socket as any).user?.sub;
    if (!senderId || typeof targetUserId !== 'string' || !targetUserId.trim() || targetUserId === senderId) {
      return;
    }

    const profiles = await getProfilesByIds([senderId, targetUserId]);
    const senderName = profiles[senderId]?.username || 'Tu amigo';
    const targetName = profiles[targetUserId]?.username || 'Amigo';

    const targetSockets = connectedUsers.get(targetUserId);
    if (targetSockets && targetSockets.size > 0) {
      for (const sId of targetSockets) {
        io.to(sId).emit(config.socketEvent, {
          senderId,
          senderName,
        });
      }
    }

    const { error: notifError } = await supabase.rpc('create_notification', {
      p_player_id: targetUserId,
      p_type: config.notifType,
      p_content: config.buildDbContent(senderName),
      p_metadata: JSON.stringify({ sender_id: senderId, sender_name: senderName }),
    });
    if (notifError) {
      console.error(`Error creando notificación ${config.notifType}:`, notifError);
    }

    sendPushToUser(targetUserId, {
      type: config.notifType,
      title: config.pushTitle,
      body: config.buildBody(senderName),
      data: { senderId, senderName },
    }).catch((err) => {
      console.error(`Error al enviar push ${config.notifType}:`, err);
    });

    socket.emit(config.ackEvent, {
      success: true,
      targetId: targetUserId,
      targetName,
    });
  }

  // Escuchar cuando un jugador presiona [👋 Notificar que entré]
  socket.on('notify_friend_connected', async (data: { targetUserId: string }) => {
    await sendFriendNotice(data?.targetUserId, {
      notifType: 'friend_connected',
      socketEvent: 'friend_just_connected',
      ackEvent: 'friend_connected_sent',
      pushTitle: '👋 ¡Amigo Conectado!',
      buildBody: (senderName) => `¡${senderName} se acaba de conectar al juego!`,
      buildDbContent: (senderName) => `👋 ¡${senderName} se acaba de conectar al juego!`,
    });
  });

  // Escuchar cuando un jugador presiona [⏳ Decirle que lo espero]
  socket.on('notify_friend_waiting', async (data: { targetUserId: string }) => {
    await sendFriendNotice(data?.targetUserId, {
      notifType: 'friend_waiting',
      socketEvent: 'friend_waiting_for_you',
      ackEvent: 'friend_waiting_sent',
      pushTitle: '⏳ ¡Te están esperando!',
      buildBody: (senderName) => `¡${senderName} se ha conectado y te está esperando para jugar!`,
      buildDbContent: (senderName) => `⏳ ¡${senderName} te está esperando para jugar!`,
    });
  });

  if (EXPOSE_RULES_VERSION) {
    socket.emit('rules_version', { rulesVersion: RULES_VERSION });
  }

  socket.on('create_room', async (data: { playerName: string, mode: '1v1' | '2v2', betAmount?: number }) => {
    if (!data || typeof data !== 'object') {
      socket.emit('error', 'Datos inválidos');
      return;
    }
    const { playerName, mode } = data;
    if (typeof playerName !== 'string' || playerName.trim().length === 0 || playerName.length > 30) {
      socket.emit('error', 'Nombre de jugador inválido');
      return;
    }
    if (mode !== '1v1' && mode !== '2v2') {
      socket.emit('error', 'Modo de juego inválido');
      return;
    }
    const betAmount = Number(data.betAmount) || 0;
    if (isNaN(betAmount) || !Number.isInteger(betAmount) || betAmount < 0 || betAmount > 1000000) {
      socket.emit('error', 'Monto de apuesta inválido');
      return;
    }

    const roomId = crypto.randomBytes(3).toString('hex').toUpperCase();
    const maxPlayers = mode === '1v1' ? 2 : 4;

    const room: Room = {
      engine: new DefaultGameEngine(),
      state: null,
      players: [{ socketId: socket.id, playerId: userId, name: playerName, userId, team: mode === '2v2' ? 1 : undefined }],
      spectators: [],
      maxPlayers,
      chatHistory: new RingBuffer<ChatMessage>(100),
      betAmount,
      prizePool: 0
    };

    await persistRoom(roomId, room);

    socket.join(roomId);
    socketToRoomMap.set(socket.id, roomId);
    socket.emit('room_created', { roomId, playerId: userId, betAmount, mode });
    console.log(`Sala ${roomId} creada por ${playerName} con apuesta ${betAmount}`);
  });

  socket.on('create_bot_room', async (data: { playerName: string, difficulty?: BotDifficulty }) => {
    if (!data || typeof data !== 'object') {
      socket.emit('error', 'Datos inválidos');
      return;
    }
    const { playerName } = data;
    if (typeof playerName !== 'string' || playerName.trim().length === 0 || playerName.length > 30) {
      socket.emit('error', 'Nombre de jugador inválido');
      return;
    }
    const difficulty: BotDifficulty = data.difficulty || 'easy';
    if (!['easy', 'medium', 'hard', 'expert'].includes(difficulty)) {
      socket.emit('error', 'Dificultad de bot inválida');
      return;
    }

    // Cerrar cualquier sala Bot anterior de este usuario para evitar salas zombis acumuladas
    await closeExistingUserBotRooms(userId);

    const botName = BOT_NAMES[difficulty];
    const roomId = crypto.randomBytes(3).toString('hex').toUpperCase();

    const room: Room = {
      engine: new DefaultGameEngine(),
      state: null,
      players: [
        { socketId: socket.id, playerId: userId, name: playerName, userId },
        { socketId: 'bot', playerId: BOT_USER_ID, name: botName, userId: BOT_USER_ID }
      ],
      spectators: [],
      maxPlayers: 2,
      chatHistory: new RingBuffer<ChatMessage>(100),
      betAmount: 0,
      prizePool: 0,
      isBot: true,
      botDifficulty: difficulty,
      createdAt: Date.now(),
      consecutiveHumanTimeouts: 0,
      pausedDueToDisconnect: false,
    };

    await persistRoom(roomId, room);

    socket.join(roomId);
    socketToRoomMap.set(socket.id, roomId);
    socket.emit('room_created', { roomId, playerId: userId, betAmount: 0, mode: '1v1' });

    const result = room.engine.startNewGame('1v1', [playerName, botName]);
    if (result.success && result.value) {
      room.state = result.value;
      (room.state!.players[0] as any).id = userId;
      (room.state!.players[1] as any).id = BOT_USER_ID;

      await startTurnTimer(roomId, room);
      broadcastGameState(roomId, room);
      scheduleBotTurnIfNeeded(roomId, room);
    }

    console.log(`Sala Bot [${difficulty}] ${roomId} creada por ${playerName}`);
  });

  socket.on('send_challenge', async (data: { receiverId: string, playerName: string, betAmount?: number, challengeMessage?: string }) => {
    if (!data || typeof data !== 'object') {
      socket.emit('error', 'Datos inválidos');
      return;
    }
    const { receiverId, playerName, challengeMessage } = data;
    if (typeof receiverId !== 'string' || receiverId.length !== 36) {
      socket.emit('error', 'Receptor inválido');
      return;
    }
    if (typeof playerName !== 'string' || playerName.trim().length === 0 || playerName.length > 30) {
      socket.emit('error', 'Nombre de jugador inválido');
      return;
    }
    const betAmount = Number(data.betAmount) || 0;
    if (isNaN(betAmount) || !Number.isInteger(betAmount) || betAmount < 0 || betAmount > 1000000) {
      socket.emit('error', 'Monto de apuesta inválido');
      return;
    }

    const roomId = crypto.randomBytes(3).toString('hex').toUpperCase();
    const cleanChallengeMessage = challengeMessage ? String(challengeMessage).substring(0, 100) : undefined;

    const room: Room = {
      engine: new DefaultGameEngine(),
      state: null,
      players: [{ socketId: socket.id, playerId: userId, name: playerName, userId }],
      spectators: [],
      maxPlayers: 2,
      chatHistory: new RingBuffer<ChatMessage>(100),
      betAmount,
      prizePool: 0
    };

    await persistRoom(roomId, room);

    socket.join(roomId);
    socketToRoomMap.set(socket.id, roomId);

    // Determinar presencia en línea y duración de expiración (1 min si está online, 10 min si está offline)
    const isReceiverOnline = connectedUsers.has(receiverId) && (connectedUsers.get(receiverId)?.size || 0) > 0;
    const durationMs = isReceiverOnline ? 60_000 : 10 * 60_000;
    const expiresAt = new Date(Date.now() + durationMs).toISOString();

    const { data: invitation, error: invError } = await supabase
      .from('game_invitations')
      .insert({
        sender_id: userId,
        receiver_id: receiverId,
        room_id: roomId,
        bet_amount: betAmount,
        status: 'pending',
        expires_at: expiresAt,
        challenge_message: cleanChallengeMessage || null
      })
      .select('id')
      .single();

    if (invError || !invitation) {
      console.error('Error creando game_invitation:', invError);
      await roomStore.delete(roomId);
      socket.emit('error', 'Error al crear el desafío');
      return;
    }

    const betText = betAmount > 0 ? ` por ${betAmount} 🪙` : '';
    const notificationText = cleanChallengeMessage || `¡${playerName} te ha desafiado${betText}!`;
    
    const { error: notifError } = await supabase.rpc('create_notification', {
      p_player_id: receiverId,
      p_type: 'game_invitation',
      p_content: notificationText,
      p_metadata: JSON.stringify({
        sender_id: userId,
        sender_name: playerName,
        invitation_id: invitation.id,
        room_id: roomId,
        bet_amount: betAmount,
        expires_at: expiresAt
      })
    });

    if (notifError) {
      console.error('Error creando notificación:', notifError);
    }

    // Enviar Push Notification siempre (permite recibir aviso si la pestaña está en segundo plano o desconectado)
    const pushPayload: PushPayload = {
      type: 'game_challenge',
      title: '⚔️ ¡Desafío en KASINO21!',
      body: cleanChallengeMessage || `¡${playerName} te ha desafiado a jugar${betText}!`,
      data: {
        invitationId: invitation.id,
        roomId,
        senderId: userId,
        senderName: playerName,
        expiresAt
      }
    };
    sendPushToUser(receiverId, pushPayload).catch(err => {
      console.error('Error al enviar push de desafío:', err);
    });

    socket.emit('room_created', {
      roomId,
      playerId: userId,
      betAmount,
      mode: '1v1'
    });

    socket.emit('challenge_sent', {
      roomId,
      invitationId: invitation.id,
      receiverId,
      expiresAt,
      isOffline: !isReceiverOnline
    });
    console.log(`Desafío ${roomId} enviado por ${playerName} a ${receiverId} (${isReceiverOnline ? 'Online' : 'Offline'})`);
  });

  socket.on('join_room', async ({ roomId: rawRoomId, playerName, isTournament, isSpectator }: { roomId: string, playerName: string, isTournament?: boolean, isSpectator?: boolean }) => {
    if (typeof rawRoomId !== 'string' || rawRoomId.trim().length === 0 || rawRoomId.length > 20) {
      socket.emit('error', 'ID de sala inválido');
      return;
    }
    if (typeof playerName !== 'string' || playerName.trim().length === 0 || playerName.length > 30) {
      socket.emit('error', 'Nombre de jugador inválido');
      return;
    }

    const roomId = rawRoomId.trim().toUpperCase();
    let room = await roomStore.get(roomId);
    const isTournamentRoom = Boolean(isTournament || room?.isTournament || roomId.startsWith('T'));

    if (isTournamentRoom && !isSpectator) {
      const existingInRoom = room?.players.find(p => p.userId === userId);
      if (!existingInRoom) {
        const participantCheck = await verifyTournamentRoomParticipant(roomId, userId);
        if (!participantCheck.allowed) {
          socket.emit('error', participantCheck.error || 'No estás autorizado para jugar en esta sala de torneo.');
          return;
        }
      }
    }

    if (!room) {
      if (isTournamentRoom && !isSpectator) {
        const newRoom: Room = {
          engine: new DefaultGameEngine(),
          state: null,
          players: [{ socketId: socket.id, playerId: userId, name: playerName, userId }],
          spectators: [],
          maxPlayers: 2,
          isTournament: true,
          chatHistory: new RingBuffer<ChatMessage>(100)
        };
        await persistRoom(roomId, newRoom);
        room = newRoom;

        socket.join(roomId);
        socketToRoomMap.set(socket.id, roomId);
        socket.emit('room_created', { roomId, playerId: userId, isTournament: true });
        console.log(`Sala de torneo ${roomId} creada automáticamente por ${playerName}`);
        startNoShowTimer(io, roomStore, roomId, userId, playerName);
        return;
      } else {
        socket.emit('error', 'La sala no existe');
        return;
      }
    }

    if (isSpectator) {
      const existingSpectator = room.spectators.find(s => s.userId === userId);
      if (existingSpectator) {
        existingSpectator.socketId = socket.id;
      } else {
        room.spectators.push({ socketId: socket.id, userId, name: playerName });
      }

      socket.join(roomId);
      socketToRoomMap.set(socket.id, roomId);
      socket.emit('room_joined_as_spectator', { roomId });
      console.log(`Espectador ${playerName} unido a la sala ${roomId}`);

      await persistRoom(roomId, room);

      if (room.state) {
        const safeState: GameState = JSON.parse(JSON.stringify(room.state));
        safeState.players.forEach(statePlayer => {
          (statePlayer as any).hand = Array.from({ length: statePlayer.hand.length }).map((_, i) => ({
            id: `hidden_${i}`, rank: '?', suit: 'hidden', value: 0
          }));
        });
        socket.emit('game_state_update', safeState);
      }

      socket.emit('chat_history', room.chatHistory.toArray());
      return;
    }

    const existingPlayer = room.players.find(p => p.userId === userId);
    if (existingPlayer) {
      existingPlayer.socketId = socket.id;
      socket.join(roomId);
      socketToRoomMap.set(socket.id, roomId);
      socket.emit('room_joined', { roomId, playerId: existingPlayer.userId, isTournament: Boolean(room.isTournament) });

      await persistRoom(roomId, room);

      if (room.state) {
        const safeState = JSON.parse(JSON.stringify(room.state));
        safeState.players.forEach((statePlayer: any) => {
          if (statePlayer.id !== existingPlayer.playerId) {
            statePlayer.hand = Array.from({ length: statePlayer.hand.length }).map((_, i) => ({
              id: `hidden_${statePlayer.id}_${i}`, rank: '?', suit: 'hidden', value: 0
            }));
          }
        });
        socket.emit('game_state_update', safeState);
      } else {
        socket.emit('player_joined', { players: room.players.map(p => p.name) });
      }

      io.to(roomId).emit('player_reconnected', { message: `${existingPlayer.name} se ha reconectado.` });
      socket.emit('player_reconnected', { message: `Te has reconectado a la partida.` });

      console.log(`Usuario reconectado: ${existingPlayer.name} a sala ${roomId}`);
      return;
    }

    if (room.betAmount && room.betAmount > 0 && !isSpectator) {
      try {
        const { data: profile } = await supabase
          .from('profiles')
          .select('coins')
          .eq('id', userId)
          .single();

        if (!profile || profile.coins < room.betAmount) {
          socket.emit('error', 'No tienes suficientes monedas para entrar a esta sala.');
          return;
        }
      } catch (error) {
        console.error('Error validando saldo:', error);
        socket.emit('error', 'Error al validar tu saldo.');
        return;
      }
    }

    if (room.players.length >= room.maxPlayers) {
      socket.emit('error', 'La sala está llena');
      return;
    }

    let assignedTeam: 1 | 2 | undefined = undefined;
    if (room.maxPlayers === 4) {
      const team1Count = room.players.filter(p => p.team === 1).length;
      const team2Count = room.players.filter(p => p.team === 2).length;
      assignedTeam = team1Count <= team2Count ? 1 : 2;
    }

    room.players.push({ socketId: socket.id, playerId: userId, name: playerName, userId, team: assignedTeam });
    socket.join(roomId);
    socketToRoomMap.set(socket.id, roomId);

    const mode = room.maxPlayers === 2 ? '1v1' : '2v2';
    socket.emit('room_joined', { roomId, playerId: userId, betAmount: room.betAmount, mode, isTournament: Boolean(room.isTournament) });

    io.to(roomId).emit('player_joined', {
      players: room.players.map(p => p.name),
      playersData: room.players.map((p: any) => ({ id: p.userId, name: p.name, team: p.team }))
    });

    socket.emit('chat_history', room.chatHistory.toArray());

    if (room.players.length === room.maxPlayers) {
      if (room.betAmount && room.betAmount > 0) {
        let allPaid = true;
        let successfulPayments: string[] = [];

        for (const player of room.players) {
          try {
            const { data: success, error: chargeError } = await supabase.rpc('atomic_charge_coins', {
              p_player_id: player.userId,
              p_amount: room.betAmount,
              p_reason: `Room Escrow: ${roomId}`,
              p_ref_id: null
            });

            if (chargeError || !success) {
              console.error(`[ESCROW] Fallo cobro a ${player.userId} (success=${success}):`, chargeError);
              allPaid = false;
              break;
            } else {
              successfulPayments.push(player.userId);
            }
          } catch (e) {
            console.error(`[ESCROW] Exception cobro a ${player.userId}:`, e);
            allPaid = false;
            break;
          }
        }

        if (!allPaid) {
          console.log(`[ESCROW] Fallo masivo en sala ${roomId}. Revirtiendo cobros a:`, successfulPayments);
          for (const uid of successfulPayments) {
            try {
              const { data: success, error: refundError } = await supabase.rpc('atomic_refund_coins', {
                p_player_id: uid,
                p_amount: room.betAmount,
                p_reason: `Refund Escrow Failed: ${roomId}`
              });
              if (refundError || !success) {
                console.error(`[ESCROW] CRÍTICO: No se pudo reembolsar a ${uid} (success=${success}):`, refundError);
              }
            } catch(e) {
              console.error(`[ESCROW] CRÍTICO: No se pudo reembolsar a ${uid}`);
            }
          }

          io.to(roomId).emit('error', 'Error al procesar las apuestas. Alguien no tiene saldo. La sala se cerrará.');
          await persistRoom(roomId, room);
          await closeRoom(roomId, 'escrow_failed');
          return;
        }

        room.prizePool = room.betAmount * room.maxPlayers;
        console.log(`[ESCROW] Sala ${roomId} recaudó ${room.prizePool} monedas en total.`);
      }

      const playerNames = room.players.map(p => p.name);
      const gameMode = room.maxPlayers === 2 ? '1v1' : '2v2';

      if (gameMode === '2v2') {
        const team1 = room.players.filter(p => p.team === 1);
        const team2 = room.players.filter(p => p.team === 2);
        room.players = [
          team1[0],
          team2[0],
          team1[1],
          team2[1]
        ].filter(Boolean) as any;
      }

      const orderedPlayerNames = room.players.map(p => p.name);
      const result = room.engine.startNewGame(gameMode, orderedPlayerNames);

      if (result.success && result.value) {
        room.state = result.value;
        room.state.players.forEach((p, index) => {
          (p as any).id = room.players[index].userId;
        });

        await persistRoom(roomId, room);

        startTurnTimer(roomId, room);

        if (room.isTournament) {
          clearNoShowTimer(roomId);
          supabase.from('tournament_matches')
            .update({ status: 'playing' })
            .eq('game_room_id', roomId)
            .then(({ error }) => {
              if (error) console.warn(`[Torneo] No se pudo actualizar status a playing para ${roomId}:`, error.message);
            });
        }

        broadcastGameState(roomId, room);
      }
    } else {
      await persistRoom(roomId, room);
      if (room.isTournament && !room.state && room.players.length === 1) {
        startNoShowTimer(io, roomStore, roomId, userId, playerName);
      }
    }
  });

  socket.on('switch_team', async ({ roomId, team }: { roomId: string, team: 1 | 2 }) => {
    const room = await roomStore.get(roomId);
    if (!room || room.state) return;

    const player = room.players.find(p => p.socketId === socket.id);
    if (!player) return;

    const teamCount = room.players.filter(p => p.team === team).length;
    if (teamCount < 2 && player.team !== team) {
      player.team = team;
      await persistRoom(roomId, room);
      io.to(roomId).emit('player_joined', {
        players: room.players.map(p => p.name),
        playersData: room.players.map((p: any) => ({ id: p.userId, name: p.name, team: p.team }))
      });
    }
  });

  socket.on('request_game_state', async ({ roomId }: { roomId: string }) => {
    if (typeof roomId !== 'string' || roomId.trim().length === 0) return;

    await roomLifecycle.withRoomLock(roomId, async () => {
      const room = await roomStore.get(roomId);
      if (!room || !room.state) {
        socket.emit('room_closed', { roomId, reason: 'room_expired' });
        return;
      }

      const isPlayer = room.players?.some((p: any) => p.userId === userId);
      const isSpectator = room.spectators?.some((s: any) => s.userId === userId);
      if (!isPlayer && !isSpectator) return;

      socket.join(roomId);
      socketToRoomMap.set(socket.id, roomId);

      if (isSpectator) {
        const spectatorEntry = room.spectators?.find((s: any) => s.userId === userId);
        if (spectatorEntry) {
          spectatorEntry.socketId = socket.id;
          await persistRoom(roomId, room);
        }
        const spectatorSafeState: GameState = JSON.parse(JSON.stringify(room.state));
        spectatorSafeState.players.forEach((statePlayer: any) => {
          statePlayer.hand = Array.from({ length: statePlayer.hand.length }).map((_, i) => ({
            id: `hidden_${statePlayer.id}_${i}`, rank: '?', suit: 'hidden', value: 0
          }));
        });
        io.to(socket.id).emit('game_state_update', spectatorSafeState);
        return;
      }

      const playerEntry = room.players.find((p: any) => p.userId === userId);
      if (playerEntry) {
        playerEntry.socketId = socket.id;
        await persistRoom(roomId, room);
      }

      // Si era una sala Bot pausada por desconexión, reanudar timers ahora
      await resumeBotRoomIfPaused(roomId, room);

      const safeState: GameState = JSON.parse(JSON.stringify(room.state));
      safeState.players.forEach((statePlayer: any) => {
        if (playerEntry && statePlayer.id !== playerEntry.playerId) {
          statePlayer.hand = Array.from({ length: statePlayer.hand.length }).map((_, i) => ({
            id: `hidden_${statePlayer.id}_${i}`, rank: '?', suit: 'hidden', value: 0
          }));
        }
      });
      io.to(socket.id).emit('game_state_update', safeState);
    });
  });

  socket.on('cancel_room', async ({ roomId, reason }: { roomId: string, reason?: string }) => {
    const normalizedRoomId = typeof roomId === 'string' ? roomId.trim().toUpperCase() : '';
    const room = await roomStore.get(normalizedRoomId);
    if (!room) return;

    const requesterIsParticipant = room.players.some((p) => p.userId === userId);
    if (!requesterIsParticipant) {
      socket.emit('error', 'No puedes cerrar una sala de la que no formas parte.');
      return;
    }

    if (room.state) {
      socket.emit('error', 'No se puede cerrar una sala con partida iniciada.');
      return;
    }

    if (room.isTournament) {
      room.players = room.players.filter((p) => p.userId !== userId);
      socket.leave(normalizedRoomId);
      if (socketToRoomMap.get(socket.id) === normalizedRoomId) {
        socketToRoomMap.delete(socket.id);
      }
      await persistRoom(normalizedRoomId, room);
      await handlePlayerLeftTournamentWait(io, roomStore, normalizedRoomId, userId);

      if (room.players.length === 0) {
        await closeRoom(normalizedRoomId, reason || 'tournament_wait_cancelled');
      } else {
        socket.emit('room_closed', { roomId: normalizedRoomId, reason: 'tournament_wait_cancelled' });
      }
      return;
    }

    await closeRoom(normalizedRoomId, reason || 'challenge_cancelled');
  });

  socket.on('join_matchmaking', async ({ playerName }: { playerName: string }) => {
    if (typeof playerName !== 'string' || playerName.trim().length === 0 || playerName.length > 30) {
      socket.emit('error', 'Nombre de jugador inválido');
      return;
    }

    let userElo = 1000;
    try {
      const { data: profile, error } = await supabase
        .from('profiles')
        .select('elo')
        .eq('id', userId)
        .single();
      if (!error && profile) {
        userElo = profile.elo || 1000;
      }
    } catch (err) {
      console.error('Error al obtener ELO de BD para matchmaking:', err);
    }

    const existing = await matchmakingStore.getPlayer(userId);
    await matchmakingStore.addPlayer({
      socketId: socket.id,
      userId: userId,
      name: playerName,
      elo: userElo,
      joinedAt: existing?.joinedAt ?? Date.now()
    });
    console.log(`Jugador ${playerName} (ELO real BD: ${userElo}) entró a la cola de Matchmaking`);
  });

  socket.on('leave_matchmaking', async () => {
    const p = await matchmakingStore.getPlayer(userId);
    if (p) {
      await matchmakingStore.removePlayer(userId);
      console.log(`Jugador ${p.name} salió de la cola de Matchmaking`);
    }
  });

  socket.on('play_action', async (action: Action) => {
    if (isRateLimited(socket.id)) return;
    let roomId = socketToRoomMap.get(socket.id);
    if (!roomId && userId) {
      const activeRoomInfo = await getUserActiveRoom(userId);
      if (activeRoomInfo) {
        roomId = activeRoomInfo.roomId;
        socketToRoomMap.set(socket.id, roomId);
        socket.join(roomId);
      }
    }
    if (!roomId) return;

    const targetRoomId = roomId;
    await roomLifecycle.withRoomLock(targetRoomId, async () => {
      const room = await roomStore.get(targetRoomId);
      if (!room || !room.state) return;

      const pEntry = room.players.find((p: any) => p.userId === userId);
      if (pEntry && pEntry.socketId !== socket.id) {
        pEntry.socketId = socket.id;
      }

      if (action.playerId !== userId) {
        socket.emit('action_error', 'Intento de falsificación de identidad');
        return;
      }

      if (room.isBot && room.pausedDueToDisconnect) {
        roomLifecycle.clearTimer('botDisconnect', targetRoomId);
        room.pausedDueToDisconnect = false;
        room.disconnectedAt = undefined;
      }

      const result = room.engine.playCard(room.state, action);

      if (result.success) {
        room.state = result.value;
        room.consecutiveHumanTimeouts = 0;
        await handlePostStateTransition(targetRoomId, room);
      } else {
        socket.emit('action_error', (result as any).error || 'Acción inválida');
      }
    });
  });

  socket.on('abandon_match', async ({ roomId }) => {
    if (typeof roomId !== 'string' || roomId.trim().length === 0) return;

    await roomLifecycle.withRoomLock(roomId, async () => {
      const room = await roomStore.get(roomId);
      if (!room || !room.state || room.state.phase === 'completed') return;

      const abandonerIndex = room.players.findIndex(p => p.socketId === socket.id || p.userId === userId);
      if (abandonerIndex === -1) return;

      const abandoner = room.players[abandonerIndex];

      let winningTeamOrPlayer: string | undefined;
      if (room.maxPlayers === 4) {
        winningTeamOrPlayer = abandoner.team === 1 ? 't2' : 't1';
      } else {
        const opponent = room.players.find(p => p.userId !== abandoner.userId);
        if (opponent) winningTeamOrPlayer = opponent.userId;
      }

      if (!winningTeamOrPlayer) return;

      roomLifecycle.clearAllTimers(roomId);

      room.state = {
        ...room.state,
        phase: 'completed',
        winnerId: winningTeamOrPlayer
      };

      await persistRoom(roomId, room);
      saveMatchResult(roomId, room);

      const prizePool = room.prizePool || 0;
      const coinsEarned = room.maxPlayers === 4 ? Math.floor(prizePool / 2) : prizePool;
      const eloEarned = 25;

      io.to(roomId).emit('match_abandoned', {
        winnerId: winningTeamOrPlayer,
        coinsEarned,
        eloEarned
      });
    });
  });

  socket.on('continue_round', async () => {
    let roomId = socketToRoomMap.get(socket.id);
    if (!roomId && userId) {
      const activeRoomInfo = await getUserActiveRoom(userId);
      if (activeRoomInfo) {
        roomId = activeRoomInfo.roomId;
        socketToRoomMap.set(socket.id, roomId);
        socket.join(roomId);
      }
    }
    if (!roomId) return;

    const targetRoomId = roomId;
    await roomLifecycle.withRoomLock(targetRoomId, async () => {
      const room = await roomStore.get(targetRoomId);
      if (!room || !room.state || room.state.phase !== 'scoring') return;

      if (room.isBot && room.pausedDueToDisconnect) {
        roomLifecycle.clearTimer('botDisconnect', targetRoomId);
        room.pausedDueToDisconnect = false;
        room.disconnectedAt = undefined;
      }

      const result = room.engine.markPlayerReady(room.state, userId);
      if (result.success && result.value) {
        room.state = result.value;
        room.consecutiveHumanTimeouts = 0;

        if (room.state.phase === 'scoring') {
          await persistRoom(targetRoomId, room);
          broadcastGameState(targetRoomId, room);
        } else {
          await handlePostStateTransition(targetRoomId, room);
        }
      }
    });
  });

  socket.on('claim_round_victory', async ({ roomId }: { roomId: string }) => {
    if (typeof roomId !== 'string' || roomId.trim().length === 0) return;

    await roomLifecycle.withRoomLock(roomId, async () => {
      const room = await roomStore.get(roomId);
      if (!room?.state || room.state.phase !== 'scoring') return;

      const requester = room.players.find(p => p.userId === userId);
      if (!requester) return;

      const readyList = room.state.readyForNextRound ?? [];
      const alreadyReady = readyList.includes(userId);
      const opponentNotReady = room.players.some(
        p => p.userId !== userId && !readyList.includes(p.userId)
      );

      if (!alreadyReady || !opponentNotReady) {
        socket.emit('error', 'No puedes reclamar victoria en este momento.');
        return;
      }

      roomLifecycle.clearAllTimers(roomId);

      // Declarar al solicitante como ganador (abandono del oponente)
      room.state = { ...room.state, phase: 'completed', winnerId: userId };
      await persistRoom(roomId, room);
      saveMatchResult(roomId, room);

      const prizePool = room.prizePool || 0;
      const coinsEarned = room.maxPlayers === 4 ? Math.floor(prizePool / 2) : prizePool;
      const eloEarned = 25;

      io.to(roomId).emit('match_abandoned', {
        winnerId: userId,
        coinsEarned,
        eloEarned
      });

      console.log(`[ScoringTimeout] ${requester.name} reclamó victoria por abandono en sala ${roomId}`);
    });
  });

  socket.on('send_message', async ({ roomId, text }: { roomId: string, text: string }) => {
    if (typeof roomId !== 'string' || roomId.trim().length === 0) return;
    if (typeof text !== 'string') return;
    const cleanText = text.trim().substring(0, 500);
    if (cleanText.length === 0) return;

    // Solo permitir reacciones/emotes (emojis cortos sin espacios o URLs de emotes equipados)
    const isEmoteUrl =
      !/\s/.test(cleanText) &&
      (cleanText.startsWith('http://') ||
        cleanText.startsWith('https://') ||
        cleanText.startsWith('/storage/v1/object/public/') ||
        cleanText.startsWith('/'));
    const isShortReaction = !/\s/.test(cleanText) && cleanText.length <= 16;
    if (!isEmoteUrl && !isShortReaction) {
      socket.emit('error', 'Solo se permiten reacciones en sala.');
      return;
    }

    // Rate limiting para reacciones por socket: máximo 1 reacción por segundo (1000ms)
    const now = Date.now();
    const chatRateLimitKey = `chat_rl_${socket.id}`;
    const lastMsgTime = actionTimestamps.get(chatRateLimitKey);
    if (lastMsgTime && (now - lastMsgTime) < 1000) {
      socket.emit('error', 'Estás enviando reacciones demasiado rápido.');
      return;
    }
    actionTimestamps.set(chatRateLimitKey, now);

    const room = await roomStore.get(roomId);
    if (!room) return;

    const player = room.players.find(p => p.socketId === socket.id);
    const spectator = room.spectators.find(s => s.socketId === socket.id);

    if (!player && !spectator) return;

    const isSpectator = !!spectator;
    const senderName = player ? player.name : spectator!.name;
    const senderId = player ? player.userId : spectator!.userId;

    const message: ChatMessage = {
      id: crypto.randomBytes(5).toString('hex'),
      senderId,
      senderName,
      text: cleanText,
      timestamp: Date.now(),
      isSpectator
    };

    room.chatHistory.push(message);
    await persistRoom(roomId, room);

    io.to(roomId).emit('receive_message', message);
  });

  socket.on('request_rematch', async ({ roomId }: { roomId: string }) => {
    if (typeof roomId !== 'string' || roomId.trim().length === 0) return;

    const room = await roomStore.get(roomId);
    if (!room || !room.state || room.state.phase !== 'completed') {
      socket.emit('error', 'La partida no ha terminado o la sala no existe.');
      return;
    }

    const requester = room.players.find(p => p.socketId === socket.id || p.userId === userId);
    if (!requester) {
      socket.emit('error', 'No eres un jugador de esta sala.');
      return;
    }

    // Si es una sala de bot
    if (room.isBot) {
      const difficulty = room.botDifficulty || 'easy';
      const botName = BOT_NAMES[difficulty];

      // Cerrar la sala bot anterior antes de abrir la revancha
      await closeExistingUserBotRooms(userId);

      const newRoomId = crypto.randomBytes(3).toString('hex').toUpperCase();

      const newRoom: Room = {
        engine: new DefaultGameEngine(),
        state: null,
        players: [
          { socketId: socket.id, playerId: userId, name: requester.name, userId },
          { socketId: 'bot', playerId: BOT_USER_ID, name: botName, userId: BOT_USER_ID }
        ],
        spectators: [],
        maxPlayers: 2,
        chatHistory: new RingBuffer<ChatMessage>(100),
        betAmount: 0,
        prizePool: 0,
        isBot: true,
        botDifficulty: difficulty,
        createdAt: Date.now(),
        consecutiveHumanTimeouts: 0,
        pausedDueToDisconnect: false,
      };

      await persistRoom(newRoomId, newRoom);

      socket.join(newRoomId);
      socketToRoomMap.set(socket.id, newRoomId);

      socket.emit('rematch_started', { roomId: newRoomId });

      const result = newRoom.engine.startNewGame('1v1', [requester.name, botName]);
      if (result.success && result.value) {
        newRoom.state = result.value;
        (newRoom.state!.players[0] as any).id = userId;
        (newRoom.state!.players[1] as any).id = BOT_USER_ID;

        await startTurnTimer(newRoomId, newRoom);
        broadcastGameState(newRoomId, newRoom);
        scheduleBotTurnIfNeeded(newRoomId, newRoom);
      }
      return;
    }

    // Multiplayer room
    let accepted = rematchRequests.get(roomId);
    if (!accepted) {
      accepted = new Set<string>();
      rematchRequests.set(roomId, accepted);
    }
    accepted.add(userId);

    // Emitir estado de revancha a toda la sala
    io.to(roomId).emit('rematch_status', {
      acceptedPlayers: Array.from(accepted),
      maxPlayers: room.maxPlayers
    });

    if (accepted.size === room.maxPlayers) {
      rematchRequests.delete(roomId);

      const newRoomId = crypto.randomBytes(3).toString('hex').toUpperCase();
      const gameMode = room.maxPlayers === 2 ? '1v1' : '2v2';

      const newRoom: Room = {
        engine: new DefaultGameEngine(),
        state: null,
        players: [],
        spectators: [],
        maxPlayers: room.maxPlayers,
        chatHistory: new RingBuffer<ChatMessage>(100),
        betAmount: room.betAmount,
        prizePool: 0
      };

      const newPlayers: typeof room.players = [];

      for (const p of room.players) {
        const userSockets = connectedUsers.get(p.userId) || new Set<string>();
        let activeSocketId = p.socketId;

        if (!io.sockets.sockets.has(activeSocketId) && userSockets.size > 0) {
          activeSocketId = Array.from(userSockets)[0];
        }

        newPlayers.push({
          socketId: activeSocketId,
          playerId: p.playerId,
          name: p.name,
          userId: p.userId,
          team: p.team
        });

        for (const sid of userSockets) {
          const s = io.sockets.sockets.get(sid);
          if (s) {
            s.leave(roomId);
            s.join(newRoomId);
            socketToRoomMap.set(sid, newRoomId);
          }
        }
      }

      newRoom.players = newPlayers;
      await persistRoom(newRoomId, newRoom);

      io.to(roomId).emit('rematch_started', { roomId: newRoomId });
      io.to(newRoomId).emit('rematch_started', { roomId: newRoomId });

      if (newRoom.betAmount && newRoom.betAmount > 0) {
        let allPaid = true;
        let successfulPayments: string[] = [];

        for (const player of newRoom.players) {
          try {
            const { data: success, error: chargeError } = await supabase.rpc('atomic_charge_coins', {
              p_player_id: player.userId,
              p_amount: newRoom.betAmount,
              p_reason: `Rematch Escrow: ${newRoomId}`,
              p_ref_id: null
            });

            if (chargeError || !success) {
              console.error(`[ESCROW-REMATCH] Fallo cobro a ${player.userId} (success=${success}):`, chargeError);
              allPaid = false;
              break;
            } else {
              successfulPayments.push(player.userId);
            }
          } catch (e) {
            console.error(`[ESCROW-REMATCH] Exception cobro a ${player.userId}:`, e);
            allPaid = false;
            break;
          }
        }

        if (!allPaid) {
          console.log(`[ESCROW-REMATCH] Fallo masivo en sala ${newRoomId}. Revirtiendo cobros a:`, successfulPayments);
          for (const uid of successfulPayments) {
            try {
              const { data: success, error: refundError } = await supabase.rpc('atomic_refund_coins', {
                p_player_id: uid,
                p_amount: newRoom.betAmount,
                p_reason: `Refund Rematch Escrow Failed: ${newRoomId}`
              });
              if (refundError || !success) {
                console.error(`[ESCROW-REMATCH] CRÍTICO: No se pudo reembolsar a ${uid} (success=${success}):`, refundError);
              }
            } catch(e) {
              console.error(`[ESCROW-REMATCH] CRÍTICO: No se pudo reembolsar a ${uid}`);
            }
          }

          io.to(newRoomId).emit('error', 'Error al procesar las apuestas. Alguien no tiene saldo. La sala se cerrará.');
          await closeRoom(newRoomId, 'escrow_failed');
          return;
        }

        newRoom.prizePool = newRoom.betAmount * newRoom.maxPlayers;
        console.log(`[ESCROW-REMATCH] Sala ${newRoomId} recaudó ${newRoom.prizePool} monedas en total.`);
      }

      if (gameMode === '2v2') {
        const team1 = newRoom.players.filter(p => p.team === 1);
        const team2 = newRoom.players.filter(p => p.team === 2);
        newRoom.players = [
          team1[0],
          team2[0],
          team1[1],
          team2[1]
        ].filter(Boolean) as any;
      }

      const orderedPlayerNames = newRoom.players.map(p => p.name);
      const result = newRoom.engine.startNewGame(gameMode, orderedPlayerNames);

      if (result.success && result.value) {
        newRoom.state = result.value;
        newRoom.state.players.forEach((p, index) => {
          (p as any).id = newRoom.players[index].userId;
        });

        await persistRoom(newRoomId, newRoom);
        startTurnTimer(newRoomId, newRoom);
        broadcastGameState(newRoomId, newRoom);
      }
    }
  });

  socket.on('request_timer', async () => {
    const roomId = socketToRoomMap.get(socket.id);
    if (!roomId) return;
    const room = await roomStore.get(roomId);
    if (!room?.lastActionTime) return;
    const remaining = Math.max(0, TURN_TIME_LIMIT_MS - (Date.now() - room.lastActionTime));
    io.to(socket.id).emit('timer_update', { remaining });
  });

  socket.on('disconnect', async () => {
    console.log(`Usuario desconectado: ${socket.id}`);
    
    if (userId) {
      const userSockets = connectedUsers.get(userId);
      if (userSockets) {
        userSockets.delete(socket.id);
        if (userSockets.size === 0) {
          connectedUsers.delete(userId);
          io.emit('online_count', { count: connectedUsers.size });
        }
      }
    }

    await matchmakingStore.removePlayer(userId);
    const roomId = socketToRoomMap.get(socket.id);
    socketToRoomMap.delete(socket.id);
    actionTimestamps.delete(socket.id);
    if (roomId) {
      await roomLifecycle.withRoomLock(roomId, async () => {
        const room = await roomStore.get(roomId);
        if (!room) return;

        const spectatorIndex = room.spectators.findIndex(s => s.socketId === socket.id);
        if (spectatorIndex !== -1) {
          room.spectators.splice(spectatorIndex, 1);
          await persistRoom(roomId, room);
          console.log(`Espectador ${socket.id} eliminado de sala ${roomId}`);
          return;
        }

        // Salas Bot: pausar inmediatamente cuando el jugador humano pierde conexión
        // y cerrar automáticamente tras 90s de gracia si no reconecta (evita partidas fantasma).
        if (room.isBot) {
          const remainingUserSockets = userId ? connectedUsers.get(userId) : undefined;
          if (remainingUserSockets && remainingUserSockets.size > 0) {
            return;
          }

          if (!room.state || room.state.phase === 'completed') {
            await closeRoom(roomId, 'human_disconnected');
            return;
          }

          roomLifecycle.clearTimer('turn', roomId);
          roomLifecycle.clearTimer('bot', roomId);
          roomLifecycle.clearTimer('scoring', roomId);
          room.pausedDueToDisconnect = true;
          room.disconnectedAt = Date.now();
          await persistRoom(roomId, room);

          console.log(`[BotRoom] Humano desconectado en sala ${roomId}. Pausando partida (${BOT_DISCONNECT_GRACE_MS / 1000}s de gracia).`);
          roomLifecycle.scheduleTimer('botDisconnect', roomId, BOT_DISCONNECT_GRACE_MS, async () => {
            await roomLifecycle.withRoomLock(roomId, async () => {
              const currentRoom = await roomStore.get(roomId);
              if (!currentRoom || !currentRoom.isBot || !currentRoom.pausedDueToDisconnect) return;
              await closeRoom(roomId, 'human_disconnected');
            });
          });
          return;
        }

        io.to(roomId).emit('player_disconnected', {
          userId: userId,
          message: 'El oponente se ha desconectado. Esperando reconexión...'
        });
        if (!room.state) {
          if (room.isTournament) {
            room.players = room.players.filter(p => p.userId !== userId);
            await persistRoom(roomId, room);
            await handlePlayerLeftTournamentWait(io, roomStore, roomId, userId);
            console.log(`[Torneo] Jugador ${userId} salió de sala de torneo ${roomId} antes de iniciar. Sala preservada.`);
          } else {
            await closeRoom(roomId, 'creator_disconnected');
          }
        } else {
          await persistRoom(roomId, room);
        }
      });
    }
  });

  // --- Championship Socket Handlers ---
  socket.on('championship_ad_completed', async (data) => {
    if (!userId || !data.eventId || !data.type) return;
    await handleChampionshipAdCompleted(io, userId, data.eventId, data.type);
  });

  socket.on('join_championship_spectator', (data) => {
    if (!data.eventId) return;
    const specRoomId = `championship_${data.eventId}`;
    socket.join(specRoomId);
    console.log(`[Championship] Espectador ${socket.id} se unió a la sala ${specRoomId}`);
  });

  socket.on('leave_championship_spectator', (data) => {
    if (!data.eventId) return;
    const specRoomId = `championship_${data.eventId}`;
    socket.leave(specRoomId);
    console.log(`[Championship] Espectador ${socket.id} abandonó la sala ${specRoomId}`);
  });
});

async function startTurnTimer(roomId: string, room: Room) {
  roomLifecycle.clearTimer('turn', roomId);

  if (!room.state || room.state.phase !== 'playing' || room.pausedDueToDisconnect) {
    return;
  }

  room.lastActionTime = Date.now();
  await persistRoom(roomId, room);

  const expectedToken = getTurnToken(room.state);

  roomLifecycle.scheduleTimer('turn', roomId, TURN_TIME_LIMIT_MS, async () => {
    await roomLifecycle.withRoomLock(roomId, async () => {
      const currentRoom = await roomStore.get(roomId);
      if (!currentRoom || !currentRoom.state || currentRoom.state.phase !== 'playing') {
        return;
      }
      if (currentRoom.pausedDueToDisconnect) {
        return;
      }
      if (getTurnToken(currentRoom.state) !== expectedToken) {
        return;
      }

      const elapsed = Date.now() - (currentRoom.lastActionTime || Date.now());
      const remaining = Math.max(0, TURN_TIME_LIMIT_MS - elapsed);

      if (remaining > 500) {
        await startTurnTimer(roomId, currentRoom);
        return;
      }

      const currentPlayerIndex = currentRoom.state.currentTurnPlayerIndex;
      const currentPlayer = currentRoom.state.players[currentPlayerIndex];
      if (!currentPlayer || !Array.isArray(currentPlayer.hand)) {
        return;
      }

      // En salas Bot, cerrar automáticamente tras 3 timeouts consecutivos del humano (90s AFK)
      if (currentRoom.isBot && currentPlayer.id !== BOT_USER_ID) {
        currentRoom.consecutiveHumanTimeouts = (currentRoom.consecutiveHumanTimeouts || 0) + 1;
        if (currentRoom.consecutiveHumanTimeouts >= MAX_BOT_AFK_TIMEOUTS) {
          console.log(
            `[BotRoom] Sala ${roomId} cerrada por AFK (${currentRoom.consecutiveHumanTimeouts} timeouts consecutivos del humano).`
          );
          await closeRoom(roomId, 'afk_timeout');
          return;
        }
      }

      if (currentPlayer.hand.length === 0) {
        (currentRoom.state as any).currentTurnPlayerIndex = (currentRoom.state.currentTurnPlayerIndex + 1) % currentRoom.state.players.length;
        await handlePostStateTransition(roomId, currentRoom);
        return;
      }

      await executeAutomatedTurn(roomId, currentRoom, currentPlayer.id, 'timeout');
    });
  });
}

async function startScoringTimer(roomId: string, room: Room) {
  roomLifecycle.clearTimer('scoring', roomId);

  if (!room.state || room.state.phase !== 'scoring' || room.pausedDueToDisconnect) {
    return;
  }

  const expectedToken = getTurnToken(room.state);

  // Salas Bot: evitar que queden abiertas eternamente si el humano no presiona "Continuar"
  if (room.isBot) {
    roomLifecycle.scheduleTimer('scoring', roomId, BOT_SCORING_TIMEOUT_MS, async () => {
      await roomLifecycle.withRoomLock(roomId, async () => {
        const currentRoom = await roomStore.get(roomId);
        if (!currentRoom?.state || currentRoom.state.phase !== 'scoring') return;
        if (getTurnToken(currentRoom.state) !== expectedToken) return;
        console.log(`[BotRoom] Sala ${roomId} cerrada por espera prolongada en fase scoring (${BOT_SCORING_TIMEOUT_MS / 1000}s).`);
        await closeRoom(roomId, 'bot_scoring_timeout');
      });
    });
    return;
  }

  // Partidas humano vs humano (PvP)
  roomLifecycle.scheduleTimer('scoring', roomId, SCORING_TIMEOUT_MS, async () => {
    await roomLifecycle.withRoomLock(roomId, async () => {
      const currentRoom = await roomStore.get(roomId);
      if (!currentRoom?.state || currentRoom.state.phase !== 'scoring') {
        return;
      }
      if (getTurnToken(currentRoom.state) !== expectedToken) {
        return;
      }

      const readyList = currentRoom.state.readyForNextRound ?? [];
      const allPlayerIds = currentRoom.players.map(p => p.userId);
      const allReady = allPlayerIds.every(id => readyList.includes(id));

      if (allReady) {
        return;
      }

      // Notificar a todos en la sala quién ya está listo
      io.to(roomId).emit('scoring_timeout', { readyPlayers: readyList });
      console.log(`[ScoringTimeout] Sala ${roomId}: timeout de 60s en fase scoring. Listos: ${readyList.join(', ')}`);
    });
  });
}

async function saveMatchResult(roomId: string, room: Room) {
  if (!room.state || room.state.phase !== 'completed') return;
  if (room.isResultSaved) {
    console.log(`[MatchResult] Partida ${roomId} ya fue guardada previamente. Ignorando.`);
    return;
  }
  room.isResultSaved = true;

  if (room.isBot) {
    const humanPlayer = room.players.find((p: any) => p.userId !== BOT_USER_ID);
    if (humanPlayer) {
      const humanState = room.state.players.find((p: any) => p.id === humanPlayer.userId);
      const botState   = room.state.players.find((p: any) => p.id === BOT_USER_ID);
      const humanWon   = room.state.winnerId === humanPlayer.userId ||
                         (!room.state.winnerId && humanState && botState && humanState.score > botState.score);
      const xpGain = humanWon ? 20 : 5;
      const { error: xpErr } = await supabase.rpc('add_player_xp', { p_player_id: humanPlayer.userId, p_xp: xpGain });
      if (xpErr) console.error('Error otorgando XP (bot):', xpErr);
      else console.log(`XP vs Bot: +${xpGain} XP → ${humanPlayer.name}`);
    }
    console.log(`Partida vs Bot ${roomId} finalizada — ELO e historial no se guardan`);
    return;
  }

  let winnerId = room.state.winnerId || null;

  if (!winnerId) {
    if (room.maxPlayers === 4) {
      const t1Score = room.state.teams?.find((t: any) => t.id === 't1')?.score || 0;
      const t2Score = room.state.teams?.find((t: any) => t.id === 't2')?.score || 0;
      if (t1Score > t2Score) winnerId = 't1';
      else if (t2Score > t1Score) winnerId = 't2';
    } else {
      const p1 = room.state.players[0];
      const p2 = room.state.players[1];
      if (p1.score > p2.score) winnerId = p1.id;
      else if (p2.score > p1.score) winnerId = p2.id;
    }
  }

  try {
    const prizePool = room.prizePool || 0;
    const isTournament = !!room.isTournament;
    const mode = room.maxPlayers === 2 ? '1v1' : '2v2';
    
    const ELO_WIN = 25;
    const ELO_LOSS = -25;
    const XP_WIN = 50;
    const XP_LOSS = 15;

    const playersData = [];

    for (let i = 0; i < room.players.length; i++) {
      const playerInfo = room.players[i];
      const playerState = room.state.players.find((p: any) => p.id === playerInfo.userId);
      
      let isWinner = false;
      if (mode === '2v2') {
        const teamId = playerInfo.team === 1 ? 't1' : 't2';
        isWinner = winnerId === teamId;
      } else {
        isWinner = winnerId === playerInfo.userId;
      }

      let coinsEarned = 0;
      if (prizePool > 0 && isWinner) {
        coinsEarned = mode === '2v2' ? Math.floor(prizePool / 2) : prizePool;
      }

      playersData.push({
        id: playerInfo.userId,
        name: playerInfo.name,
        score: playerState?.score || 0,
        is_winner: isWinner,
        elo_change: isWinner ? ELO_WIN : ELO_LOSS,
        coins_earned: coinsEarned,
        xp_gained: isWinner ? XP_WIN : XP_LOSS
      });
    }

    console.log(`[MatchResult] Sala ${roomId}: ${playersData.length} jugadores, winnerId=${winnerId}`);

    for (const pd of playersData) {
      try {
        await supabase.rpc('assign_daily_quests', { p_player_id: pd.id });
      } catch (questAssignErr) {
        console.warn(`[MatchResult] Error asignando quests a ${pd.id}:`, questAssignErr);
      }
    }

    const dbWinnerId = (mode === '2v2' && (winnerId === 't1' || winnerId === 't2')) ? null : winnerId;

    const { error: atomicError } = await supabase.rpc('process_match_results', {
      p_room_id: roomId,
      p_game_mode: mode,
      p_winner_id: dbWinnerId,
      p_is_tournament: isTournament,
      p_players_data: playersData
    });

    if (atomicError) {
      console.error(`[MatchResult] Error guardando resultados atómicos de la sala ${roomId}:`, atomicError);
    } else {
      console.log(`[MatchResult] Resultados procesados y guardados en DB para la sala ${roomId}`);

      for (const pd of playersData) {
        const playerInRoom = room.players.find((p: any) => p.userId === pd.id);
        if (playerInRoom) {
          io.to(playerInRoom.socketId).emit('stats_updated', {
            playerId: pd.id,
            eloChange: pd.elo_change,
            coinsEarned: pd.coins_earned,
            xpGained: pd.xp_gained,
            isWinner: pd.is_winner
          });
        }
      }
    }

    if (isTournament && winnerId) {
      await processTournamentAdvancement(io, roomStore, roomId, winnerId, true);
    }

  } catch (error) {
    console.error('Error general guardando resultado de partida:', error);
  }
}

function broadcastGameState(roomId: string, room: Room) {
  if (!room.state) return;
  const fullState = room.state;

  room.players.forEach((p: any) => {
    let activeSocketId = p.socketId;
    if (p.userId && connectedUsers.has(p.userId)) {
      const userSockets = connectedUsers.get(p.userId);
      if (userSockets && userSockets.size > 0) {
        const latestSocketId = Array.from(userSockets)[userSockets.size - 1];
        if (latestSocketId && latestSocketId !== p.socketId) {
          activeSocketId = latestSocketId;
          p.socketId = latestSocketId;
          socketToRoomMap.set(latestSocketId, roomId);
          const socketObj = io.sockets.sockets.get(latestSocketId);
          if (socketObj) socketObj.join(roomId);
        }
      }
    }

    const safeState = Object.assign({}, fullState, {
      players: fullState.players.map((sp: any) => {
        if (sp.id === p.playerId) return sp;
        return Object.assign({}, sp, {
          hand: sp.hand.map((_: any, i: number) => ({
            id: `hidden_${sp.id}_${i}`, rank: '?', suit: 'hidden', value: 0
          }))
        });
      })
    });
    if (activeSocketId) {
      io.to(activeSocketId).emit('game_state_update', safeState);
    }
  });

  if (room.spectators && room.spectators.length > 0) {
    const spectatorSafeState = Object.assign({}, fullState, {
      players: fullState.players.map((sp: any) => Object.assign({}, sp, {
        hand: sp.hand.map((_: any, i: number) => ({
          id: `hidden_${sp.id}_${i}`, rank: '?', suit: 'hidden', value: 0
        }))
      }))
    });
    room.spectators.forEach((s: any) => {
      let activeSocketId = s.socketId;
      if (s.userId && connectedUsers.has(s.userId)) {
        const userSockets = connectedUsers.get(s.userId);
        if (userSockets && userSockets.size > 0) {
          const latestSocketId = Array.from(userSockets)[userSockets.size - 1];
          if (latestSocketId) activeSocketId = latestSocketId;
        }
      }
      if (activeSocketId) {
        io.to(activeSocketId).emit('game_state_update', spectatorSafeState);
      }
    });
  }
}

setInterval(async () => {
  try {
    const { data, error } = await supabase.rpc('cleanup_old_notifications', {
      p_days: 30
    });
    if (error) {
      console.error('Error en cleanup de notificaciones:', error);
    } else if (data && data > 0) {
      console.log(`Notificaciones limpiadas: ${data}`);
    }
  } catch (err) {
    console.error('Error en cleanup de notificaciones:', err);
  }
}, 60 * 60 * 1000);

setInterval(async () => {
  try {
    const { data, error } = await supabase.rpc('cleanup_expired_invitations');
    if (error) {
      console.error('Error en cleanup de invitaciones:', error);
    } else if (data && data > 0) {
      console.log(`Invitaciones expiradas limpiadas: ${data}`);
    }
  } catch (err) {
    console.error('Error en cleanup de invitaciones:', err);
  }
}, 5 * 60 * 1000);

async function checkScheduledEvents() {
  try {
    await processScheduledTournamentTick(io, roomStore);
  } catch (err) {
    console.error('[Eventos] Error en checkScheduledEvents:', err);
  }
}

const EVENT_CHECK_INTERVAL = 60 * 1000;
setInterval(checkScheduledEvents, EVENT_CHECK_INTERVAL);
checkScheduledEvents();

// Sweeper periódico de salas inactivas / finalizadas en RAM + Redis (cada 5 min)
setInterval(async () => {
  const now = Date.now();
  const candidates: { roomId: string; reason: string }[] = [];

  for (const [roomId, room] of roomStore.getLocalEntries().entries()) {
    const lastActivity = room.lastActionTime || room.createdAt || 0;
    const ageMs = now - lastActivity;

    if (room.state?.phase === 'completed' && ageMs > COMPLETED_ROOM_SWEEP_MS) {
      candidates.push({ roomId, reason: 'completed_room_expired' });
    } else if (!room.state && !room.isTournament && ageMs > UNSTARTED_ROOM_SWEEP_MS) {
      candidates.push({ roomId, reason: 'unstarted_room_expired' });
    } else if (room.isBot && ageMs > BOT_ROOM_IDLE_SWEEP_MS) {
      candidates.push({ roomId, reason: 'bot_room_idle_expired' });
    }
  }

  for (const { roomId, reason } of candidates) {
    try {
      await roomLifecycle.withRoomLock(roomId, async () => {
        await closeRoom(roomId, reason);
      });
    } catch (err) {
      console.error(`[RoomSweeper] Error limpiando sala ${roomId}:`, err);
    }
  }

  if (candidates.length > 0) {
    console.log(`[RoomSweeper] Limpiadas ${candidates.length} salas inactivas/expiradas.`);
  }
}, 5 * 60 * 1000);

// --- Public Championship Endpoints ---
app.get('/api/championship/active', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('events')
      .select('*')
      .eq('is_championship', true)
      .in('championship_phase', ['league', 'cut', 'final'])
      .order('created_at', { ascending: false })
      .limit(1)
      .single();
    if (error && error.code !== 'PGRST116') throw error;
    res.json(data || null);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

app.get('/api/championship/:id/leaderboard', getLeaderboard);

app.get('/api/championship/:id/pool', async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase
      .from('events')
      .select('current_prize_usd, global_ad_views, max_prize_usd, base_prize_usd, championship_phase')
      .eq('id', id)
      .single();
    if (error) throw error;
    res.json(data);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// --- Admin Championship Endpoints ---
app.post('/api/admin/championship', requireAuth, requireAdmin, createChampionship);
app.put('/api/admin/championship/:id', requireAuth, requireAdmin, updateChampionship);
app.post('/api/admin/championship/:id/force-cut', requireAuth, requireAdmin, forceCutChampionship);
app.post('/api/admin/championship/:id/start-final', requireAuth, requireAdmin, startFinalChampionship(io));
app.post('/api/admin/championship/:id/pause-final', requireAuth, requireAdmin, pauseFinalChampionship);
app.post('/api/admin/championship/:id/resume-final', requireAuth, requireAdmin, resumeFinalChampionship);
app.post('/api/admin/championship/:id/cancel', requireAuth, requireAdmin, cancelChampionship);
app.get('/api/admin/championship/:id/leaderboard', requireAuth, requireAdmin, getLeaderboard);
app.post('/api/admin/championship/:id/disqualify/:userId', requireAuth, requireAdmin, disqualifyUser);
app.get('/api/admin/championship/:id/kyc-queue', requireAuth, requireAdmin, getKycQueue);
app.post('/api/admin/championship/:id/kyc/:userId/approve', requireAuth, requireAdmin, approveKyc);
app.post('/api/admin/championship/:id/kyc/:userId/reject', requireAuth, requireAdmin, rejectKyc);
app.post('/api/admin/championship/:id/match/:matchId/force-winner', requireAuth, requireAdmin, forceMatchWinner);
app.post('/api/admin/championship/:id/match/:matchId/walkover', requireAuth, requireAdmin, walkoverMatch);
app.get('/api/admin/championship/:id/analytics', requireAuth, requireAdmin, getAnalytics);
app.post('/api/admin/championship/:id/prizes/remind', requireAuth, requireAdmin, remindPrizes);

if (CASH_PRIZES_ENABLED) {
  initChampionshipTimers(io, roomStore);
}

const CLUSTER_PORT = process.env.NODE_APP_INSTANCE
  ? parseInt(process.env.PORT || '4000', 10) + parseInt(process.env.NODE_APP_INSTANCE, 10)
  : parseInt(process.env.PORT || '4000', 10);
httpServer.listen(CLUSTER_PORT, () => {
  console.log(`Servidor Casino 21 corriendo en el puerto ${CLUSTER_PORT}`);
});
