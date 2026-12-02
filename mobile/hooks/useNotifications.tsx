import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '../services/supabase';
import { useAuth } from './useAuth';
import { useGame } from './useGame';
import { useAudio } from './useAudio';
import { socketService } from '../services/socket';
import { appEvents } from '../utils/events';
import { triggerHaptic } from '../utils/haptics';

export interface ToastAction {
  label: string;
  onClick: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
}

export interface ToastNotification {
  id: string;
  title: string;
  message: string;
  type?: 'info' | 'success' | 'warning';
  iconEmoji?: string;
  avatarUrl?: string | null;
  avatarFallback?: string;
  onPress?: () => void;
  friendRequestData?: {
    id: string;
    senderId: string;
    username: string;
  };
  actions?: ToastAction[];
}

export interface AppNotification {
  id: string;
  type: string;
  content: string;
  created_at: string;
  is_read: boolean;
  metadata?: Record<string, any>;
}

export interface GameInviteToastData {
  invitationId: string;
  senderId: string;
  username: string;
  elo: number;
  level: number;
  wins: number;
  losses: number;
  xp: number;
  roomId: string;
  expiresAt: string;
}

interface NotificationsContextType {
  pendingFriendRequests: number;
  pendingGameInvites: number;
  totalPending: number;
  toast: ToastNotification | null;
  showToast: (notif: Omit<ToastNotification, 'id'>) => void;
  dismissToast: () => void;
  handleFriendRequest: (id: string, status: 'accepted' | 'rejected') => Promise<void>;
  activeGameInvitation: GameInviteToastData | null;
  setActiveGameInvitation: React.Dispatch<React.SetStateAction<GameInviteToastData | null>>;
  handleGameInvite: (invitationId: string, status: 'accepted' | 'rejected', roomId?: string) => Promise<void>;
  appNotifications: AppNotification[];
  unreadCount: number;
  markNotificationAsRead: (id: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  deleteReadNotifications: () => Promise<void>;
  deleteNotification: (id: string) => Promise<void>;
  showNotificationsModal: boolean;
  setShowNotificationsModal: React.Dispatch<React.SetStateAction<boolean>>;
}

const NotificationsContext = createContext<NotificationsContextType | null>(null);

function useNotificationsInternal(): NotificationsContextType {
  const { user, profile } = useAuth();
  const { gameState } = useGame();
  const { playSfx } = useAudio();
  const gameStateRef = useRef(gameState);
  const seenGameInviteIdsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLoggedNotifsRef = useRef(false);

  useEffect(() => {
    gameStateRef.current = gameState;
  }, [gameState]);

  const [pendingFriendRequests, setPendingFriendRequests] = useState(0);
  const [pendingGameInvites, setPendingGameInvites] = useState(0);
  const [toast, setToast] = useState<ToastNotification | null>(null);
  const [activeGameInvitation, setActiveGameInvitation] = useState<GameInviteToastData | null>(null);
  const [appNotifications, setAppNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotificationsModal, setShowNotificationsModal] = useState(false);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback(
    (notif: Omit<ToastNotification, 'id'>) => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      const id = Math.random().toString(36).substring(2, 9);
      setToast({ ...notif, id });
      triggerHaptic('light');
      playSfx('notification');
      toastTimerRef.current = setTimeout(() => {
        setToast((current) => (current?.id === id ? null : current));
      }, 6500);
    },
    [playSfx]
  );

  useEffect(() => {
    if (!user) return;

    let isMounted = true;

    const buildAndShowGameInvite = async (inviteRow: any) => {
      if (!inviteRow?.id || !inviteRow?.sender_id || !inviteRow?.room_id) return;
      if (seenGameInviteIdsRef.current.has(inviteRow.id)) return;
      if (
        gameStateRef.current &&
        (gameStateRef.current.phase as any) !== 'completed' &&
        (gameStateRef.current.phase as any) !== 'setup'
      ) {
        return;
      }

      const { data: sender } = await supabase
        .from('profiles')
        .select('id, username, elo, level, wins, losses, xp')
        .eq('id', inviteRow.sender_id)
        .single();

      if (!sender || !isMounted) return;

      const inviteData: GameInviteToastData = {
        invitationId: inviteRow.id,
        senderId: inviteRow.sender_id,
        username: sender.username,
        elo: sender.elo || 1000,
        level: sender.level || 1,
        wins: sender.wins || 0,
        losses: sender.losses || 0,
        xp: sender.xp || 0,
        roomId: inviteRow.room_id,
        expiresAt: inviteRow.expires_at || new Date(Date.now() + 60000).toISOString(),
      };

      seenGameInviteIdsRef.current.add(inviteRow.id);
      console.log('Incoming game invitation received from API:', inviteData);
      setActiveGameInvitation(inviteData);
    };

    const fetchCounts = async () => {
      try {
        const { count: friendCount } = await supabase
          .from('friend_requests')
          .select('*', { count: 'exact', head: true })
          .eq('receiver_id', user.id)
          .eq('status', 'pending');

        const { count: gameCount } = await supabase
          .from('game_invitations')
          .select('*', { count: 'exact', head: true })
          .eq('receiver_id', user.id)
          .eq('status', 'pending');

        const { data: notifs } = await supabase
          .from('notifications')
          .select('*')
          .eq('player_id', user.id)
          .order('created_at', { ascending: false })
          .limit(20);

        const { data: latestPendingInvite } = await supabase
          .from('game_invitations')
          .select('id, sender_id, room_id, expires_at, status, created_at')
          .eq('receiver_id', user.id)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!isMounted) return;

        setPendingFriendRequests(friendCount || 0);
        setPendingGameInvites(gameCount || 0);

        if (notifs) {
          if (!hasLoggedNotifsRef.current) {
            hasLoggedNotifsRef.current = true;
            console.log('Notifications from API:', notifs);
          }
          setAppNotifications(notifs as AppNotification[]);
          setUnreadCount(notifs.filter((n) => !n.is_read).length);
        }

        if (latestPendingInvite && latestPendingInvite.room_id) {
          await buildAndShowGameInvite(latestPendingInvite);
        }
      } catch (error: any) {
        if (!isMounted) return;
        console.warn('Error fetching notification counts:', error);
      }
    };

    fetchCounts();
    const pollingId = setInterval(fetchCounts, 10000);

    // 1. Suscripción a notificaciones de la app
    const notifChannel = supabase
      .channel(`mobile_notifs_${user.id}_${Date.now()}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `player_id=eq.${user.id}` },
        (payload) => {
          const newNotif = payload.new as AppNotification;
          setAppNotifications((prev) => {
            if (prev.some((n) => n.id === newNotif.id)) return prev;
            return [newNotif, ...prev];
          });
          setUnreadCount((prev) => prev + 1);

          // Mostrar toast en tiempo real si es aviso del sistema o social (invitaciones y torneos usan su propio toast interactivo)
          if (
            newNotif.type !== 'game_invitation' &&
            newNotif.type !== 'friend_request' &&
            newNotif.type !== 'tournament_match_invite'
          ) {
            showToast({
              title: '🔔 Nuevo Aviso',
              message: newNotif.content,
              type: 'info',
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'notifications', filter: `player_id=eq.${user.id}` },
        (payload) => {
          setAppNotifications((prev) =>
            prev.map((n) => (n.id === payload.new.id ? (payload.new as AppNotification) : n))
          );
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'notifications', filter: `player_id=eq.${user.id}` },
        (payload) => {
          setAppNotifications((prev) => prev.filter((n) => n.id !== payload.old.id));
        }
      )
      .subscribe();

    // 2. Suscripción a friend_requests con Toast interactivo
    const friendChannel = supabase
      .channel(`mobile_friend_reqs_${user.id}_${Date.now()}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'friend_requests', filter: `receiver_id=eq.${user.id}` },
        async (payload) => {
          setPendingFriendRequests((prev) => prev + 1);
          const { data: sender } = await supabase
            .from('profiles')
            .select('username')
            .eq('id', payload.new.sender_id)
            .single();

          if (sender && isMounted) {
            showToast({
              title: '🤝 Solicitud de Amistad',
              message: `${sender.username} quiere ser tu amigo`,
              type: 'info',
              friendRequestData: {
                id: payload.new.id,
                senderId: payload.new.sender_id,
                username: sender.username,
              },
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'friend_requests', filter: `receiver_id=eq.${user.id}` },
        (payload) => {
          if (payload.new.status !== 'pending') {
            setPendingFriendRequests((prev) => Math.max(0, prev - 1));
          }
        }
      )
      .subscribe();

    // 3. Suscripción a game_invitations
    const gameChannel = supabase
      .channel(`mobile_game_invites_${user.id}_${Date.now()}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'game_invitations', filter: `receiver_id=eq.${user.id}` },
        async (payload) => {
          setPendingGameInvites((prev) => prev + 1);
          await buildAndShowGameInvite(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'game_invitations', filter: `receiver_id=eq.${user.id}` },
        (payload) => {
        if (payload.new.status !== 'pending') {
            setPendingGameInvites((prev) => Math.max(0, prev - 1));
            seenGameInviteIdsRef.current.delete(payload.new.id);
            setActiveGameInvitation((curr) => (curr?.invitationId === payload.new.id ? null : curr));
            supabase
              .from('notifications')
              .update({ is_read: true })
              .eq('player_id', user.id)
              .eq('type', 'game_invitation')
              .contains('metadata', { invitation_id: payload.new.id })
              .then(() => {});
          }
        }
      )
      .subscribe();

    return () => {
      isMounted = false;
      clearInterval(pollingId);
      supabase.removeChannel(notifChannel);
      supabase.removeChannel(friendChannel);
      supabase.removeChannel(gameChannel);
    };
  }, [user, showToast, dismissToast]);

  // 4. Suscripción a eventos de presencia de amigos por Socket.io (idéntico a Web)
  useEffect(() => {
    if (!user) return;
    let isMounted = true;
    let attachedSocket: any = null;

    const handleOnlineFriendsSummary = (payload: {
      count?: number;
      friends: Array<{ id: string; username: string; status?: 'online' | 'in_match'; roomId?: string }>;
    }) => {
      if (!isMounted || !payload || !Array.isArray(payload.friends) || payload.friends.length === 0) return;

      const matchFriend = payload.friends.find((f) => f.status === 'in_match');
      if (matchFriend) {
        showToast({
          title: '🎮 Amigo en Partida',
          message: `Tu amigo ${matchFriend.username} está jugando una partida.`,
          type: 'info',
          actions: [
            {
              label: '⏳ Decirle que lo espero',
              variant: 'primary',
              onClick: () => {
                socketService.notifyFriendWaiting(matchFriend.id);
                dismissToast();
              },
            },
            {
              label: 'Abrir Social',
              variant: 'secondary',
              onClick: () => {
                appEvents.emit('open_social_tab', { tab: 'friends' });
                dismissToast();
              },
            },
          ],
        });
        return;
      }

      if (payload.friends.length === 1) {
        const friend = payload.friends[0];
        showToast({
          title: '⚡ Amigo en Línea',
          message: `Tu amigo ${friend.username} está activo en el juego.`,
          type: 'info',
          actions: [
            {
              label: '👋 Notificar que entré',
              variant: 'primary',
              onClick: () => {
                socketService.notifyFriendConnected(friend.id);
                dismissToast();
              },
            },
            {
              label: 'Abrir Social',
              variant: 'secondary',
              onClick: () => {
                appEvents.emit('open_social_tab', { tab: 'friends' });
                dismissToast();
              },
            },
          ],
        });
        return;
      }

      const previewNames = payload.friends.slice(0, 2).map((f) => f.username).join(', ');
      const extraCount = Math.max(0, payload.friends.length - 2);
      const message =
        extraCount > 0
          ? `${previewNames} y ${extraCount} más están conectados.`
          : `${previewNames} están conectados.`;

      showToast({
        title: `🟢 ${payload.friends.length} amigos en línea`,
        message,
        type: 'info',
        actions: [
          {
            label: 'Ver amigos',
            variant: 'primary',
            onClick: () => {
              appEvents.emit('open_social_tab', { tab: 'friends' });
              dismissToast();
            },
          },
        ],
      });
    };

    const handleFriendJustConnected = (payload: { senderId?: string; senderName?: string; friendId?: string; username?: string }) => {
      const senderId = payload?.senderId || payload?.friendId;
      if (!isMounted) return;
      const friendName = payload?.senderName || payload?.username || 'Tu amigo';
      showToast({
        title: '👋 ¡Amigo Conectado!',
        message: `¡${friendName} se acaba de conectar al juego!`,
        type: 'info',
        actions: senderId
          ? [
              {
                label: '⏳ Avisar que lo esperas',
                variant: 'primary',
                onClick: () => {
                  socketService.notifyFriendWaiting(senderId);
                  dismissToast();
                },
              },
              {
                label: 'Ver en Social',
                variant: 'secondary',
                onClick: () => {
                  appEvents.emit('open_social_tab', { tab: 'friends' });
                  dismissToast();
                },
              },
            ]
          : undefined,
      });
    };

    const handleFriendWaitingForYou = (payload: { senderId?: string; senderName?: string; fromUserId?: string; fromUsername?: string }) => {
      if (!isMounted) return;
      const fromName = payload?.senderName || payload?.fromUsername || 'Un amigo';
      showToast({
        title: '⏳ ¡Te están esperando!',
        message: `¡${fromName} se ha conectado y te está esperando para jugar!`,
        type: 'warning',
        actions: [
          {
            label: 'Ir a Social',
            variant: 'primary',
            onClick: () => {
              appEvents.emit('open_social_tab', { tab: 'friends' });
              dismissToast();
            },
          },
        ],
      });
    };

    const handleFriendConnectedSent = (payload: { targetId?: string; targetName?: string; friendId?: string }) => {
      if (!isMounted) return;
      const targetName = payload?.targetName || 'tu amigo';
      showToast({
        title: '✅ Notificación Enviada',
        message: `Le avisamos a ${targetName} que estás en el juego.`,
        type: 'success',
      });
    };

    const handleFriendWaitingSent = (payload: { targetId?: string; targetName?: string; friendId?: string }) => {
      if (!isMounted) return;
      const targetName = payload?.targetName || 'tu amigo';
      showToast({
        title: '📣 Aviso Enviado',
        message: `Le avisamos a ${targetName} que lo estás esperando para jugar.`,
        type: 'success',
      });
    };

    const handleTournamentInvite = (payload: {
      roomId?: string;
      eventTitle?: string;
      roundName?: string;
      senderName?: string;
      isSenderWaiting?: boolean;
    }) => {
      if (!isMounted || !payload?.roomId) return;
      const rival = payload.senderName || 'Tu rival';
      const title = payload.isSenderWaiting
        ? `⚔️ ¡${rival} te espera en mesa!`
        : `🔔 ¡${rival} te llama a jugar!`;
      const body = payload.eventTitle
        ? `${rival} te espera en ${payload.roundName ? `${payload.roundName} de ` : ''}"${payload.eventTitle}".`
        : `${rival} está listo para tu partida de torneo.`;
      appEvents.emit('tournament_refresh');
      showToast({
        title,
        message: body,
        type: 'warning',
        actions: [
          {
            label: '⚔️ Entrar a Jugar',
            variant: 'primary',
            onClick: () => {
              appEvents.emit('join_game_from_invite', {
                roomId: payload.roomId,
                isTournament: true,
                isSpectator: false,
              });
              dismissToast();
            },
          },
          {
            label: 'Ver Torneos',
            variant: 'secondary',
            onClick: () => {
              appEvents.emit('open_events_tab');
              dismissToast();
            },
          },
        ],
      });
    };

    const handleTournamentOpponentWaiting = (payload: {
      roomId?: string;
      eventTitle?: string;
      roundName?: string;
      waitingPlayerName?: string;
    }) => {
      handleTournamentInvite({
        roomId: payload?.roomId,
        eventTitle: payload?.eventTitle,
        roundName: payload?.roundName,
        senderName: payload?.waitingPlayerName,
        isSenderWaiting: true,
      });
    };

    const handleTournamentReady = (payload: { gameRoomId?: string; eventId?: string }) => {
      if (!isMounted || !payload?.gameRoomId) return;
      appEvents.emit('tournament_refresh');
      showToast({
        title: '🏆 ¡Tu Cruce de Torneo Está Listo!',
        message: 'Ya tienes rival asignado. Entra a la mesa para jugar tu partida.',
        type: 'success',
        actions: [
          {
            label: '⚔️ Jugar Ahora',
            variant: 'primary',
            onClick: () => {
              appEvents.emit('join_game_from_invite', {
                roomId: payload.gameRoomId,
                isTournament: true,
                isSpectator: false,
              });
              dismissToast();
            },
          },
        ],
      });
    };

    const handleTournamentStarted = (payload: { eventTitle?: string }) => {
      if (!isMounted) return;
      appEvents.emit('tournament_refresh');
      showToast({
        title: '🏆 ¡Torneo Iniciado!',
        message: `Las llaves de "${payload?.eventTitle || 'tu torneo'}" ya comenzaron.`,
        type: 'success',
        actions: [
          {
            label: 'Ver Llave',
            variant: 'primary',
            onClick: () => {
              appEvents.emit('open_events_tab');
              dismissToast();
            },
          },
        ],
      });
    };

    const handleTournamentCheckInOpen = (payload: { eventTitle?: string }) => {
      if (!isMounted) return;
      appEvents.emit('tournament_refresh');
      showToast({
        title: '✅ ¡Check-in Abierto!',
        message: `Confirma tu asistencia para "${payload?.eventTitle || 'tu torneo'}" antes del inicio.`,
        type: 'warning',
        actions: [
          {
            label: 'Confirmar',
            variant: 'primary',
            onClick: () => {
              appEvents.emit('open_events_tab');
              dismissToast();
            },
          },
        ],
      });
    };

    const handleTournamentWalkoverWon = (payload: { message?: string }) => {
      if (!isMounted) return;
      appEvents.emit('tournament_refresh');
      showToast({
        title: '⚖️ ¡Avanzaste por Walkover!',
        message: payload?.message || 'Tu rival no se presentó a tiempo. Avanzaste a la siguiente ronda.',
        type: 'success',
      });
    };

    socketService
      .connect()
      .then((socket) => {
        if (!isMounted) return;
        attachedSocket = socket;
        socket.on('online_friends_summary', handleOnlineFriendsSummary);
        socket.on('friend_just_connected', handleFriendJustConnected);
        socket.on('friend_waiting_for_you', handleFriendWaitingForYou);
        socket.on('friend_connected_sent', handleFriendConnectedSent);
        socket.on('friend_waiting_sent', handleFriendWaitingSent);
        socket.on('tournament_invite', handleTournamentInvite);
        socket.on('tournament_opponent_waiting', handleTournamentOpponentWaiting);
        socket.on('tournament_ready', handleTournamentReady);
        socket.on('tournament_started', handleTournamentStarted);
        socket.on('tournament_checkin_open', handleTournamentCheckInOpen);
        socket.on('tournament_walkover_won', handleTournamentWalkoverWon);
      })
      .catch(() => {});

    return () => {
      isMounted = false;
      if (attachedSocket) {
        attachedSocket.off('online_friends_summary', handleOnlineFriendsSummary);
        attachedSocket.off('friend_just_connected', handleFriendJustConnected);
        attachedSocket.off('friend_waiting_for_you', handleFriendWaitingForYou);
        attachedSocket.off('friend_connected_sent', handleFriendConnectedSent);
        attachedSocket.off('friend_waiting_sent', handleFriendWaitingSent);
        attachedSocket.off('tournament_invite', handleTournamentInvite);
        attachedSocket.off('tournament_opponent_waiting', handleTournamentOpponentWaiting);
        attachedSocket.off('tournament_ready', handleTournamentReady);
        attachedSocket.off('tournament_started', handleTournamentStarted);
        attachedSocket.off('tournament_checkin_open', handleTournamentCheckInOpen);
        attachedSocket.off('tournament_walkover_won', handleTournamentWalkoverWon);
      }
    };
  }, [user, showToast, dismissToast]);

  const handleFriendRequest = useCallback(
    async (id: string, status: 'accepted' | 'rejected') => {
      if (!user) return;
      try {
        const { data: result, error: rpcError } = await supabase.rpc('respond_friend_request', {
          p_request_id: id,
          p_user_id: user.id,
          p_action: status,
        });

        if (rpcError) {
          showToast({
            title: '⚠️ Aviso',
            message: rpcError.message || 'No se pudo procesar la solicitud.',
            type: 'warning',
          });
          return;
        } else if (
          typeof result === 'object' &&
          result !== null &&
          result.success === false &&
          result.status !== 'already_friends'
        ) {
          showToast({
            title: '⚠️ Aviso',
            message: result.message || 'No se pudo procesar la solicitud.',
            type: 'warning',
          });
          setToast(null);
          return;
        }

        setPendingFriendRequests((prev) => Math.max(0, prev - 1));
        setToast(null);
        showToast({
          title: status === 'accepted' ? '🤝 ¡Nuevo Amigo!' : 'Solicitud rechazada',
          message:
            status === 'accepted'
              ? 'Solicitud aceptada. ¡Ahora pueden jugar juntos!'
              : 'Has rechazado la solicitud de amistad.',
          type: status === 'accepted' ? 'success' : 'info',
        });
      } catch (err) {
        console.warn('Error respondiendo solicitud de amistad:', err);
      }
    },
    [user, showToast]
  );

  const handleGameInvite = useCallback(
    async (invitationId: string, status: 'accepted' | 'rejected', roomId?: string) => {
      if (!user) return;

      try {
        if (status === 'accepted') {
          const { data: invCheck } = await supabase
            .from('game_invitations')
            .select('status')
            .eq('id', invitationId)
            .single();

          if (invCheck && (invCheck.status === 'cancelled' || invCheck.status === 'expired')) {
            setActiveGameInvitation(null);
            showToast({
              title: '⚠️ Invitación Cancelada',
              message: 'El jugador que te invitó ya canceló la sala de espera.',
              type: 'warning',
            });
            return;
          }
        }

        await supabase.from('game_invitations').update({ status }).eq('id', invitationId);

        if (status === 'rejected' && roomId) {
          try {
            const socket = await socketService.connect();
            socket.emit('cancel_room', { roomId, reason: 'challenge_rejected' });
          } catch (err) {
            console.warn('No se pudo cancelar sala de desafío rechazada:', err);
          }
        }

        setActiveGameInvitation(null);

        if (status === 'accepted' && roomId) {
          const socket = await socketService.connect();
          socket.emit('join_room', {
            roomId,
            playerName: profile?.username || 'Jugador K21',
          });
          appEvents.emit('room_joined_event', { roomId });
        }
      } catch (err) {
        console.warn('Error resolviendo game invitation:', err);
      }
    },
    [user, profile?.username, showToast]
  );

  const markNotificationAsRead = useCallback(
    async (id: string) => {
      if (!user) return;
      setAppNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
      setUnreadCount((prev) => Math.max(0, prev - 1));
      try {
        await supabase.rpc('mark_notification_read', {
          p_notification_id: id,
          p_player_id: user.id,
        });
      } catch (error) {
        console.warn('Error marcando notificación como leída:', error);
      }
    },
    [user]
  );

  const markAllAsRead = useCallback(async () => {
    if (!user) return;
    setAppNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    setUnreadCount(0);
    try {
      await supabase.rpc('mark_all_notifications_read', {
        p_player_id: user.id,
      });
    } catch (error) {
      console.warn('Error marcando todas las notificaciones como leídas:', error);
    }
  }, [user]);

  const deleteReadNotifications = useCallback(async () => {
    if (!user) return;
    setAppNotifications((prev) => prev.filter((n) => !n.is_read));
    try {
      await supabase.rpc('delete_read_notifications', {
        p_player_id: user.id,
      });
    } catch (error) {
      console.warn('Error eliminando notificaciones leídas:', error);
    }
  }, [user]);

  const deleteNotification = useCallback(
    async (id: string) => {
      if (!user) return;
      setAppNotifications((prev) => {
        const target = prev.find((n) => n.id === id);
        if (target && !target.is_read) {
          setUnreadCount((u) => Math.max(0, u - 1));
        }
        return prev.filter((n) => n.id !== id);
      });
      try {
        await supabase.rpc('delete_notification', {
          p_notification_id: id,
          p_player_id: user.id,
        });
      } catch (error) {
        console.warn('Error eliminando notificación:', error);
      }
    },
    [user]
  );

  return {
    pendingFriendRequests,
    pendingGameInvites,
    totalPending: pendingFriendRequests + pendingGameInvites,
    toast,
    showToast,
    dismissToast,
    handleFriendRequest,
    activeGameInvitation,
    setActiveGameInvitation,
    handleGameInvite,
    appNotifications,
    unreadCount,
    markNotificationAsRead,
    markAllAsRead,
    deleteReadNotifications,
    deleteNotification,
    showNotificationsModal,
    setShowNotificationsModal,
  };
}

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const value = useNotificationsInternal();
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export function useNotifications(): NotificationsContextType {
  const ctx = useContext(NotificationsContext);
  if (!ctx) {
    throw new Error('useNotifications must be used within a NotificationsProvider');
  }
  return ctx;
}
