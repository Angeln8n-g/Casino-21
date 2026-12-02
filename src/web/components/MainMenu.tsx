import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useGame } from '../hooks/useGame';
import { GameMode } from '../../domain/types';
import { socketService } from '../services/socket';
import { useAuth } from '../hooks/useAuth';
import { updateSEO, resetSEO } from '../utils/seo';
import { SocialPanel } from './SocialPanel';
import { RecentAchievements } from './RecentAchievements';
import { QuickStats } from './QuickStats';
import { ProfileHistory } from './ProfileHistory';
import { DailyQuests } from './DailyQuests';
import { Store } from './Store';
import { TopNavbar } from './TopNavbar';
import { Sidebar } from './Sidebar';
import type { DesktopTab } from './TopNavbar';
import { EventsPage } from './EventsPage';
import { AdminPanel } from './AdminPanel';
import { motion } from 'framer-motion';
import { Menu, X, Download } from 'lucide-react';
import { APK_DOWNLOAD_URL, APK_FILENAME, APK_VERSION, APK_SIZE_LABEL } from '../utils/apkDownload';
import { useNotifications } from '../hooks/useNotifications';
import { NotificationToast } from './NotificationToast';
import { GameInvitationModal } from './GameInvitationModal';
import { WelcomeModal } from './WelcomeModal';
import { useAudio } from '../hooks/useAudio';
import { AudioControlButton } from './AudioControlButton';
import { QRCodeSVG } from 'qrcode.react';
import { LobbyMusicSelector } from './LobbyMusicSelector';
import { TournamentLobbyBanner } from './tournament/TournamentLobbyBanner';
import { TournamentWaitingRoomCard } from './tournament/TournamentWaitingRoomCard';
import { ReferralModal } from './championship/ReferralModal';
import { useFocusTrap } from '../hooks/useFocusTrap';
import mainMenuBg from '../../Public/background.webp';
import brand21Icon from '../../Public/brand21Icon-164.webp';

export function MainMenu() {
  const { gameState, setGameState, setLocalPlayerId } = useGame();
  const { profile, signOut } = useAuth();
  const { toast, dismissToast, totalPending, appNotifications, unreadCount, markAllAsRead, markNotificationAsRead, deleteReadNotifications, deleteNotification, handleGameInvite, activeGameInvitation, setActiveGameInvitation } = useNotifications();
  const { playSfx } = useAudio();
  
  const [playerName, setPlayerName] = useState(profile?.username || 'Jugador');
  const [roomIdInput, setRoomIdInput] = useState('');
  const [mode, setMode] = useState<GameMode>('1v1');
  const [mobileTab, setMobileTab] = useState<'social' | 'lobby' | 'stats' | 'events' | 'store' | 'admin'>('lobby');
  const [desktopTab, setDesktopTab] = useState<DesktopTab>('all');
  const [leftCollapsed, setLeftCollapsed] = useState(() => {
    try {
      return localStorage.getItem('casino21_ui_leftCollapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [rightCollapsed, setRightCollapsed] = useState(() => {
    try {
      return localStorage.getItem('casino21_ui_rightCollapsed') === 'true';
    } catch {
      return false;
    }
  });
  
  const [view, setView] = useState<'menu' | 'waiting'>('menu');
  const [currentRoomId, setCurrentRoomId] = useState<string | null>(null);
  const [playersInRoom, setPlayersInRoom] = useState<string[]>([]);
  const [playersInRoomData, setPlayersInRoomData] = useState<Array<{name: string, id?: string, avatar?: string | null, team?: 1 | 2}>>([]);
  const [error, setError] = useState('');
  
  // ─── Modal Apuesta Sala ───
  const [showBetModal, setShowBetModal] = useState(false);
  const betModalRef = useFocusTrap({ isOpen: showBetModal, onClose: () => setShowBetModal(false) });
  const [betAmount, setBetAmount] = useState<number>(0);
  const [roomBet, setRoomBet] = useState<number>(0); // Guardamos la apuesta de la sala actual
  const [roomMode, setRoomMode] = useState<'1v1' | '2v2'>('1v1'); // Selección de modo al crear sala
  
  // ─── Countdown ───
  const [countdown, setCountdown] = useState<number | null>(null);

  // ─── FASE 8: Matchmaking State ───
  const [isMatchmaking, setIsMatchmaking] = useState(false);
  const [matchmakingTime, setMatchmakingTime] = useState(0);
  const [matchFound, setMatchFound] = useState<{roomId: string, players: any[]} | null>(null);
  const matchmakingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const previousPlayersInRoomRef = useRef(0);
  const [linkCopied, setLinkCopied] = useState(false);
  const [pendingTournamentMatch, setPendingTournamentMatch] = useState<{gameRoomId: string; eventId: string} | null>(null);
  const [pendingTournamentInvite, setPendingTournamentInvite] = useState<{
    roomId: string;
    eventTitle: string;
    senderName: string;
    roundName?: string;
    message?: string;
    isSenderWaiting?: boolean;
  } | null>(null);
  const [tournamentLiveNotice, setTournamentLiveNotice] = useState<{ eventId: string; text: string } | null>(null);
  const [tournamentRewardModal, setTournamentRewardModal] = useState<{
    eventId: string;
    eventTitle: string;
    place: number;
    coinsAwarded: number;
    xpAwarded: number;
    itemAwardedId: string | null;
  } | null>(null);
  const [isReferralModalOpen, setIsReferralModalOpen] = useState(false);
  const joinParamHandled = useRef(false);
  const inviteRoomParamHandled = useRef(false);
  const hasRequestedStateRef = useRef(false);

  const showLobbyDesktop = desktopTab === 'all' || desktopTab === 'lobby';

  useEffect(() => {
    const handleOpenReferral = () => setIsReferralModalOpen(true);
    window.addEventListener('open_referral_modal', handleOpenReferral);
    return () => window.removeEventListener('open_referral_modal', handleOpenReferral);
  }, []);

  useEffect(() => {
    updateSEO({
      title: 'KASINO21 — Juego de Cartas Competitivo Online Gratis | 1v1 y 2v2 Multijugador',
      description: 'KASINO21 es el juego de cartas competitivo multijugador online gratis. Juega partidas ranked 1v1 y 2v2, sube de rango ELO, completa misiones diarias, desbloquea logros y compite en torneos semanales. ¡Juega ahora desde tu navegador!',
      canonical: 'https://kasino21.com/',
    });
    return () => resetSEO();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('casino21_ui_leftCollapsed', String(leftCollapsed));
    } catch {}
  }, [leftCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem('casino21_ui_rightCollapsed', String(rightCollapsed));
    } catch {}
  }, [rightCollapsed]);

  useEffect(() => {
    if (view !== 'waiting') {
      previousPlayersInRoomRef.current = 0;
      hasRequestedStateRef.current = false;
      return;
    }

    if (playersInRoom.length > previousPlayersInRoomRef.current && previousPlayersInRoomRef.current > 0) {
      playSfx('cardDeal', { volumeMultiplier: 0.75 });
    }

    previousPlayersInRoomRef.current = playersInRoom.length;
  }, [playersInRoom.length, playSfx, view]);

  useEffect(() => {
    if (view !== 'waiting') return;
    if (gameState) return;
    if (!currentRoomId) return;

    const expectedPlayers = mode === '1v1' ? 2 : 4;
    if (playersInRoom.length !== expectedPlayers) return;
    if (hasRequestedStateRef.current) return;
    
    // Si la sala está llena, iniciamos el countdown
    if (countdown === null) {
      setCountdown(3);
      playSfx('turnChange');
      return;
    }
    
    if (countdown > 0) {
      const timer = setTimeout(() => {
        setCountdown(prev => prev !== null ? prev - 1 : null);
        playSfx('turnChange', { playbackRate: 1 + (4 - countdown) * 0.1 });
      }, 1000);
      return () => clearTimeout(timer);
    }

    if (countdown === 0) {
      hasRequestedStateRef.current = true;
      try {
        const socket = socketService.getSocket();
        socket.emit('request_game_state', { roomId: currentRoomId });
      } catch {}
    }
  }, [currentRoomId, gameState, mode, playersInRoom.length, view, countdown, playSfx]);

  // ─── Desktop Invitation & Spectator Listener ───
  useEffect(() => {
    const handleJoinGameFromInvite = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { roomId, isTournament, isSpectator } = customEvent.detail;
      setRoomIdInput(roomId);
      
      if (isTournament || (roomId && roomId.toUpperCase().startsWith('T'))) {
        localStorage.setItem('casino21_isTournament', 'true');
      } else {
        localStorage.removeItem('casino21_isTournament');
      }
      
      if (playerName.trim() && roomId) {
        socketService.connect().then(socket => {
          socket.emit('join_room', { roomId: roomId.toUpperCase(), playerName, isTournament, isSpectator });
        }).catch(err => setError(err.message || 'Error conectando al servidor...'));
      }
    };

    window.addEventListener('join_game_from_invite', handleJoinGameFromInvite);
    return () => {
      window.removeEventListener('join_game_from_invite', handleJoinGameFromInvite);
    };
  }, [playerName]);

  useEffect(() => {
    const handleOpenSocialTab = () => {
      setDesktopTab('social');
      setMobileTab('social');
    };
    const handleOpenEventsTab = (e: Event) => {
      const targetEventId = (e as CustomEvent)?.detail?.eventId;
      if (targetEventId) {
        try {
          sessionStorage.setItem('casino21_open_tournament_id', String(targetEventId));
        } catch {}
      }
      setDesktopTab('events');
      setMobileTab('events');
      if (targetEventId) {
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open_tournament_bracket', { detail: { eventId: targetEventId } }));
        }, 80);
      }
    };
    window.addEventListener('open_social_tab', handleOpenSocialTab);
    window.addEventListener('open_events_tab', handleOpenEventsTab);
    return () => {
      window.removeEventListener('open_social_tab', handleOpenSocialTab);
      window.removeEventListener('open_events_tab', handleOpenEventsTab);
    };
  }, []);

  useEffect(() => {
    if (profile?.username) {
      setPlayerName(profile.username);
    }
  }, [profile]);

  // ─── Auto-join / Deep-link via ?joinInviteRoomId=, ?openSocial= y ?openTab=events&eventId= ───
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const joinInviteRoomId = params.get('joinInviteRoomId');
    const openSocial = params.get('openSocial');
    const openTab = params.get('openTab');
    const deepLinkEventId = params.get('eventId');

    if (!joinInviteRoomId && !openSocial && !openTab) return;

    const url = new URL(window.location.href);
    let urlModified = false;

    if (openSocial) {
      url.searchParams.delete('openSocial');
      urlModified = true;
      setDesktopTab('social');
      setMobileTab('social');
    }

    if (openTab === 'events') {
      url.searchParams.delete('openTab');
      if (deepLinkEventId) {
        url.searchParams.delete('eventId');
        try {
          sessionStorage.setItem('casino21_open_tournament_id', deepLinkEventId);
        } catch {}
      }
      urlModified = true;
      setDesktopTab('events');
      setMobileTab('events');
      if (deepLinkEventId) {
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('open_tournament_bracket', { detail: { eventId: deepLinkEventId } }));
        }, 120);
      }
    }

    if (joinInviteRoomId && !inviteRoomParamHandled.current) {
      const normalizedRoom = joinInviteRoomId.trim().toUpperCase();
      setRoomIdInput(normalizedRoom);

      // Esperar a que cargue el perfil antes de consumir el parámetro y emitir join_room
      if (profile?.username) {
        inviteRoomParamHandled.current = true;
        url.searchParams.delete('joinInviteRoomId');
        url.searchParams.delete('invitationId');
        url.searchParams.delete('isTournament');
        url.searchParams.delete('eventId');
        urlModified = true;

        const isTournament =
          params.get('isTournament') === 'true' || normalizedRoom.startsWith('T');
        if (isTournament) {
          localStorage.setItem('casino21_isTournament', 'true');
        } else {
          localStorage.removeItem('casino21_isTournament');
        }

        socketService
          .connect()
          .then((socket) => {
            socket.emit('join_room', {
              roomId: normalizedRoom,
              playerName: profile.username,
              isTournament,
            });
          })
          .catch((err) => setError(err.message || 'Error conectando al servidor...'));
      }
    }

    if (urlModified) {
      window.history.replaceState({}, '', url.pathname + url.search);
    }
  }, [profile?.username]);

  // ─── Auto-join via ?join= query param ───
  useEffect(() => {
    if (joinParamHandled.current) return;
    const params = new URLSearchParams(window.location.search);
    const joinCode = params.get('join');
    if (joinCode) {
      joinParamHandled.current = true;
      setRoomIdInput(joinCode.toUpperCase());
      // Clean the URL without reload
      const url = new URL(window.location.href);
      url.searchParams.delete('join');
      window.history.replaceState({}, '', url.pathname + url.search);
      // Auto-join once profile is ready
      if (profile?.username) {
        socketService.connect().then(socket => {
          socket.emit('join_room', { roomId: joinCode.toUpperCase(), playerName: profile.username });
        }).catch(err => setError(err.message || 'Error conectando al servidor...'));
      }
    }
  }, [profile?.username]);

  // ─── Socket Logic (UNTOUCHED) ───
  useEffect(() => {
    let mounted = true;

    const setupSocket = async () => {
      try {
        const socket = await socketService.connect();
        
        if (!mounted) return;

        const savedRoomId = localStorage.getItem('casino21_roomId');
        if (savedRoomId && profile?.username) {
          socket.emit('join_room', { roomId: savedRoomId, playerName: profile.username });
        }

        socket.on('room_created', ({ roomId, playerId, betAmount, mode, isTournament }) => {
          playSfx('cardPlay', { volumeMultiplier: 0.8 });
          setCurrentRoomId(roomId);
          setLocalPlayerId(playerId);
          if (betAmount !== undefined) setRoomBet(betAmount);
          if (mode) setMode(mode);
          localStorage.setItem('casino21_roomId', roomId);
          localStorage.setItem('casino21_playerId', playerId);
          localStorage.removeItem('casino21_spectatorRoomId');
          if (isTournament || (typeof roomId === 'string' && roomId.toUpperCase().startsWith('T'))) {
            localStorage.setItem('casino21_isTournament', 'true');
          } else {
            localStorage.removeItem('casino21_isTournament');
          }
          setPlayersInRoom([playerName]);
          setPlayersInRoomData([{ name: playerName, id: playerId, avatar: profile?.equipped_avatar || profile?.avatar_url }]);
          setCountdown(null);
          setView('waiting');
          setError('');
        });

        socket.on('room_joined', ({ roomId, playerId, betAmount, mode, isTournament }) => {
          playSfx('cardPlay', { volumeMultiplier: 0.8 });
          setCurrentRoomId(roomId);
          setLocalPlayerId(playerId);
          if (betAmount !== undefined) setRoomBet(betAmount);
          if (mode) setMode(mode);
          localStorage.setItem('casino21_roomId', roomId);
          localStorage.setItem('casino21_playerId', playerId);
          localStorage.removeItem('casino21_spectatorRoomId');
          if (isTournament || (typeof roomId === 'string' && roomId.toUpperCase().startsWith('T'))) {
            localStorage.setItem('casino21_isTournament', 'true');
          } else {
            localStorage.removeItem('casino21_isTournament');
          }
          setCountdown(null);
          setView('waiting');
          setError('');
        });

        // ─── FASE 7: Espectador uniéndose ───
        socket.on('room_joined_as_spectator', ({ roomId }) => {
          playSfx('cardPlay', { volumeMultiplier: 0.65, playbackRate: 1.05 });
          setCurrentRoomId(roomId);
          // Omitimos el localPlayerId porque no vamos a jugar
          // En lugar de ir a 'waiting', podemos ir directamente al juego o mantener una vista
          // El App.tsx se encarga de mostrar el GameScreen cuando hay currentRoomId
          // Necesitaremos decirle al GameScreen que somos espectadores
          // Podemos usar un estado global o local. Por simplicidad, agregamos un item a localStorage temporalmente
          localStorage.setItem('casino21_spectatorRoomId', roomId);
          if (roomId.toUpperCase().startsWith('T')) {
            localStorage.setItem('casino21_isTournament', 'true');
          }
          setCountdown(null);
          setView('waiting'); // Se cambiará automáticamente a GameScreen cuando llegue el estado
          setError('');
        });

        socket.on('player_joined', async ({ players, playersData }) => {
          setPlayersInRoom(players);
          
          // Si el backend envía playersData (ID y Nombre), usamos eso para buscar avatares
          if (playersData && Array.isArray(playersData)) {
            // Intentar buscar los avatares en Supabase
            try {
              const ids = playersData.map(p => p.id).filter(Boolean);
              if (ids.length > 0) {
                const { supabase } = await import('../services/supabase');
                const { data } = await supabase.from('profiles').select('id, avatar_url, equipped_avatar').in('id', ids);
                
                const enrichedPlayers = playersData.map(p => {
                  const dbProfile = data?.find(row => row.id === p.id);
                  return {
                    ...p,
                    avatar: dbProfile ? (dbProfile.equipped_avatar || dbProfile.avatar_url) : null
                  };
                });
                setPlayersInRoomData(enrichedPlayers);
              } else {
                setPlayersInRoomData(playersData);
              }
            } catch (e) {
              setPlayersInRoomData(playersData);
            }
          } else {
            // Fallback si no hay playersData
            setPlayersInRoomData(players.map((name: string) => ({ name })));
          }
          
          // Only switch view if not already waiting. RoomId will be set by room_joined if this player just joined
          setView(prevView => prevView === 'menu' ? 'waiting' : prevView);
        });

        socket.on('error', (msg: string) => {
          playSfx('error');
          setError(msg);
          // Si hay un error grave (como sala llena o escrow), regresar al lobby
          if (msg.includes('sala se cerrará') || msg.includes('llena') || msg.includes('saldo')) {
            setView('menu');
            setCurrentRoomId(null);
            setPlayersInRoom([]);
            setPlayersInRoomData([]);
            setCountdown(null);
            localStorage.removeItem('casino21_roomId');
            localStorage.removeItem('casino21_playerId');
          }
        });

        socket.on('room_closed', ({ roomId, reason }: { roomId: string; reason?: string }) => {
          playSfx('error', { volumeMultiplier: 0.9 });
          setView('menu');
          setCurrentRoomId(null);
          setPlayersInRoom([]);
          setPlayersInRoomData([]);
          setCountdown(null);
          setIsMatchmaking(false);
          setMatchFound(null);
          if (matchmakingIntervalRef.current) clearInterval(matchmakingIntervalRef.current);
          localStorage.removeItem('casino21_roomId');
          localStorage.removeItem('casino21_playerId');
          localStorage.removeItem('casino21_spectatorRoomId');
          if (reason === 'challenge_rejected') {
            setError('Tu desafío fue rechazado.');
          } else if (reason === 'challenge_expired') {
            setError('Tu desafío expiró sin respuesta.');
          } else if (reason === 'challenge_cancelled') {
            setError('El desafío fue cancelado.');
          } else if (reason === 'escrow_failed') {
            setError('La sala fue cerrada porque alguien no tenía suficientes monedas.');
          } else if (reason === 'tournament_wait_cancelled') {
            setError('');
          } else {
            setError(`La sala ${roomId} fue cerrada.`);
          }
        });

        // ─── FASE 8: Matchmaking Events ───
        socket.on('match_found', (data: { roomId: string, players: any[] }) => {
          playSfx('matchFound', { volumeMultiplier: 1.1 });
          setIsMatchmaking(false);
          if (matchmakingIntervalRef.current) clearInterval(matchmakingIntervalRef.current);
          setMatchFound(data);
          
          // IMPORTANTE: Establecer localPlayerId para que el cliente sepa que es su turno
          const myPlayer = data.players.find(p => p.id === profile?.id) || data.players.find(p => p.name === playerName);
          if (myPlayer) {
            setLocalPlayerId(myPlayer.id);
            setCurrentRoomId(data.roomId);
            localStorage.setItem('casino21_roomId', data.roomId);
            localStorage.setItem('casino21_playerId', myPlayer.id);
          }
          
          // Limpiar notificación tras 3 segundos (el juego arranca automáticamente)
          setTimeout(() => {
            setMatchFound(null);
          }, 3500);
        });

        socket.on('tournament_ready', (data: { gameRoomId: string; eventId: string }) => {
          setPendingTournamentMatch(data);
          setTimeout(() => setPendingTournamentMatch(null), 30000);
        });

        socket.on('tournament_invite', (data: {
          roomId: string;
          eventTitle: string;
          senderName: string;
          roundName?: string;
          message?: string;
          isSenderWaiting?: boolean;
        }) => {
          setPendingTournamentInvite(data);
          playSfx('notification');
          setTimeout(() => setPendingTournamentInvite(null), 45000);
        });

        socket.on('tournament_opponent_waiting', (data: {
          roomId: string;
          eventId: string;
          eventTitle?: string;
          roundName?: string;
          waitingPlayerName: string;
        }) => {
          setPendingTournamentInvite({
            roomId: data.roomId,
            eventTitle: data.eventTitle || 'Torneo Oficial',
            senderName: data.waitingPlayerName || 'Tu rival',
            roundName: data.roundName,
            isSenderWaiting: true,
          });
          playSfx('notification');
          window.dispatchEvent(new CustomEvent('tournament_Refresh'));
          setTimeout(() => setPendingTournamentInvite(null), 60000);
        });

        socket.on('tournament_started', (data: { eventId: string; eventTitle: string }) => {
          playSfx('turnChange');
          window.dispatchEvent(new CustomEvent('tournament_Refresh'));
          setTournamentLiveNotice({
            eventId: data.eventId,
            text: `🏆 ¡Las llaves de "${data.eventTitle}" han comenzado! Haz clic para ver tu llave.`,
          });
          setTimeout(() => setTournamentLiveNotice(null), 25000);
        });

        socket.on('tournament_checkin_open', (data: { eventId: string; eventTitle: string }) => {
          playSfx('chipsClink');
          window.dispatchEvent(new CustomEvent('tournament_Refresh'));
          setTournamentLiveNotice({
            eventId: data.eventId,
            text: `✅ ¡Check-in abierto para "${data.eventTitle}"! Confirma tu asistencia ahora.`,
          });
          setTimeout(() => setTournamentLiveNotice(null), 25000);
        });

        socket.on('tournament_walkover_won', (data: { eventId: string; message?: string }) => {
          playSfx('chipsClink');
          window.dispatchEvent(new CustomEvent('tournament_Refresh'));
          setTournamentLiveNotice({
            eventId: data.eventId,
            text: data.message || '⚖️ ¡Avanzaste a la siguiente ronda por incomparecencia (Walkover)!',
          });
          setTimeout(() => setTournamentLiveNotice(null), 20000);
        });

        socket.on('tournament_rewards_distributed', (data: {
          eventId: string;
          eventTitle: string;
          place: number;
          coinsAwarded: number;
          xpAwarded: number;
          itemAwardedId: string | null;
        }) => {
          playSfx('chipsClink');
          window.dispatchEvent(new CustomEvent('coins_updated'));
          window.dispatchEvent(new CustomEvent('profile_updated'));
          window.dispatchEvent(new CustomEvent('tournament_Refresh'));
          setTournamentRewardModal(data);
        });
        // ─── FIN FASE 8 ───

      } catch (err) {
        console.error("Error conectando socket:", err);
      }
    };

    setupSocket();

    return () => {
      mounted = false;
      try {
        const socket = socketService.getSocket();
        socket.off('room_created');
        socket.off('room_joined');
        socket.off('player_joined');
        socket.off('error');
        socket.off('room_closed');
        socket.off('match_found');
        socket.off('room_joined_as_spectator');
        socket.off('tournament_ready');
        socket.off('tournament_invite');
        socket.off('tournament_opponent_waiting');
        socket.off('tournament_started');
        socket.off('tournament_checkin_open');
        socket.off('tournament_walkover_won');
        socket.off('tournament_rewards_distributed');
        if (matchmakingIntervalRef.current) clearInterval(matchmakingIntervalRef.current);
      } catch (e) {
        // Socket might not be connected yet
      }
    };
  }, [playerName, setGameState, setLocalPlayerId, profile?.id, playSfx]);
  // ─── END Socket Logic ───

  const handleCreateRoomClick = () => {
    if (!playerName.trim()) return setError('Ingresa tu nombre');
    playSfx('cardPlay', { volumeMultiplier: 0.65, playbackRate: 1.08 });
    setShowBetModal(true);
  };

  const handleCreateRoomConfirm = async () => {
    try {
      if (profile && betAmount > profile.coins) {
        playSfx('error');
        return setError('No tienes suficientes monedas para esta apuesta.');
      }
      setMode(roomMode); // Sincronizamos el estado global del modo
      const socket = await socketService.connect();
      playSfx('chipsClink', { volumeMultiplier: 0.8 });
      socket.emit('create_room', { playerName, mode: roomMode, betAmount });
      setShowBetModal(false);
    } catch (e: any) {
      console.error("Error en handleCreateRoomConfirm:", e);
      setError(e.message || 'Error conectando al servidor...');
    }
  };

  const handleCancelRoom = () => {
    try {
      if (currentRoomId) {
        const socket = socketService.getSocket();
        playSfx('error', { volumeMultiplier: 0.75 });
        socket.emit('cancel_room', { roomId: currentRoomId });
      }
    } catch (e) {}
  };

  const handlePlayVsBot = async (difficulty: 'easy' | 'medium' | 'hard' | 'expert' = 'easy') => {
    if (!playerName.trim()) return setError('Ingresa tu nombre');

    try {
      const socket = await socketService.connect();
      playSfx('cardPlay', { volumeMultiplier: 0.65, playbackRate: 0.9 });
      socket.emit('create_bot_room', { playerName, difficulty });
    } catch (e: any) {
      console.error('Error creando sala vs bot:', e);
      setError(e.message || 'Error conectando al servidor...');
    }
  };

  const handleJoinRoom = async () => {
    if (!playerName.trim()) return setError('Ingresa tu nombre');
    if (!roomIdInput.trim()) return setError('Ingresa el código de la sala');
    
    try {
      const socket = await socketService.connect();
      playSfx('cardPlay', { volumeMultiplier: 0.75 });
      socket.emit('join_room', { roomId: roomIdInput.toUpperCase(), playerName });
    } catch (e: any) {
      console.error(e);
      setError(e.message || 'Error conectando al servidor...');
    }
  };

  const handleSwitchTeam = (team: 1 | 2) => {
    if (!currentRoomId) return;
    try {
      const socket = socketService.getSocket();
      socket.emit('switch_team', { roomId: currentRoomId, team });
      playSfx('chipsClink', { volumeMultiplier: 0.5 });
    } catch (e) {}
  };

  // ─── FASE 8: Matchmaking Logic ───
  const startMatchmaking = async () => {
    if (!playerName.trim()) return setError('Ingresa tu nombre');
    try {
      const socket = await socketService.connect();
      playSfx('cardPlay', { volumeMultiplier: 0.8, playbackRate: 1.06 });
      socket.emit('join_matchmaking', { 
        playerName, 
        elo: profile?.elo || 1000 
      });
      setIsMatchmaking(true);
      setMatchmakingTime(0);
      setError('');
      
      if (matchmakingIntervalRef.current) clearInterval(matchmakingIntervalRef.current);
      matchmakingIntervalRef.current = setInterval(() => {
        setMatchmakingTime(prev => prev + 1);
      }, 1000);
      
    } catch (e: any) {
      console.error("Error en startMatchmaking:", e);
      setError(e.message || 'Error conectando al servidor...');
    }
  };

  const cancelMatchmaking = () => {
    try {
      const socket = socketService.getSocket();
      playSfx('error', { volumeMultiplier: 0.7 });
      socket.emit('leave_matchmaking');
      setIsMatchmaking(false);
      if (matchmakingIntervalRef.current) clearInterval(matchmakingIntervalRef.current);
    } catch (e) {}
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };
  // ─── FIN FASE 8 ───

  // ─── Share helpers ───
  const getJoinUrl = useCallback(() => {
    const base = window.location.origin + window.location.pathname;
    return `${base}?join=${currentRoomId}`;
  }, [currentRoomId]);

  const handleCopyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(getJoinUrl());
      playSfx('cardPlay', { volumeMultiplier: 0.5 });
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      // Fallback: select-copy
      const ta = document.createElement('textarea');
      ta.value = getJoinUrl();
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    }
  }, [getJoinUrl, playSfx]);

  const handleNativeShare = useCallback(async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Kasino21 — Unete a mi sala',
          text: `Unete a mi sala en Kasino21. Codigo: ${currentRoomId}`,
          url: getJoinUrl(),
        });
      } catch { /* user cancelled */ }
    } else {
      handleCopyLink();
    }
  }, [currentRoomId, getJoinUrl, handleCopyLink]);

  // ─── Waiting Room View ───
  if (view === 'waiting') {
    if (currentRoomId && currentRoomId.toUpperCase().startsWith('T')) {
      return (
        <TournamentWaitingRoomCard
          roomId={currentRoomId}
          playerName={playerName}
          playerAvatar={profile?.equipped_avatar || profile?.avatar_url}
          playersInRoomData={playersInRoomData}
          countdown={countdown}
          onCancelRoom={handleCancelRoom}
        />
      );
    }

    const qrSize =
      typeof window !== 'undefined'
        ? Math.min(170, Math.max(120, Math.round(window.innerWidth * 0.36)))
        : 140;

    return (
      <div className="flex items-center justify-center min-h-screen p-4 md:p-6 relative z-10">
        <div className="glass-panel-strong p-5 md:p-8 max-w-md w-full text-center animate-fade-in">
          <div className="flex justify-end mb-4">
            <AudioControlButton compact />
          </div>
          {/* Room Code */}
          <div className="mb-4">
            <p className="text-gray-500 text-[10px] uppercase tracking-[0.2em] font-bold mb-1">Código de Sala</p>
            <h2 className="text-3xl sm:text-4xl font-display font-black text-casino-gold tracking-widest animate-glow-pulse inline-block">
              {currentRoomId}
            </h2>
          </div>

          {/* ─── QR Code & Share Section ─── */}
          <div className="mb-6 flex flex-col items-center gap-4">
            <div className="relative p-2.5 bg-white rounded-2xl shadow-[0_0_30px_rgba(251,191,36,0.15)] group">
              <QRCodeSVG
                value={getJoinUrl()}
                size={qrSize}
                level="M"
                bgColor="#ffffff"
                fgColor="#0f172a"
              />
              {/* Subtle glow on hover */}
              <div className="absolute inset-0 rounded-2xl border-2 border-casino-gold/0 group-hover:border-casino-gold/40 transition-all duration-500" />
            </div>
            <p className="text-gray-500 text-xs">Escanea para unirte al instante</p>

            {/* Action Buttons */}
            <div className="flex gap-2 w-full max-w-xs">
              <button
                onClick={handleCopyLink}
                className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all border ${
                  linkCopied
                    ? 'bg-casino-emerald/20 border-casino-emerald/50 text-casino-emerald'
                    : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/10 hover:border-white/20'
                }`}
              >
                <span>{linkCopied ? '✓' : '🔗'}</span>
                {linkCopied ? 'Copiado' : 'Copiar enlace'}
              </button>
              {'share' in navigator && (
                <button
                  onClick={handleNativeShare}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all border bg-blue-500/10 border-blue-500/30 text-blue-400 hover:bg-blue-500/20 hover:border-blue-500/50"
                >
                  <span>📤</span>
                  Compartir
                </button>
              )}
            </div>
          </div>
          
          {/* ─── Player Slots & Countdown ─── */}
          <div className="mb-8">
            <h3 className="section-header text-center mb-4">
              Jugadores ({playersInRoom.length}/{mode === '1v1' ? 2 : 4})
            </h3>
            
            {roomBet > 0 && (
              <div className="flex justify-center mb-4">
                <span className="bg-yellow-500/20 text-yellow-400 border border-yellow-500/30 px-3 py-1 rounded-full text-xs font-bold shadow-[0_0_10px_rgba(234,179,8,0.3)]">
                  Apuesta: 🪙 {roomBet}
                </span>
              </div>
            )}

            {/* Layout de equipos si es 2v2 */}
            {mode === '2v2' ? (
              <div className="grid grid-cols-2 gap-4 relative">
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-black/80 rounded-full w-8 h-8 flex items-center justify-center border border-white/10 z-10 font-black text-[10px] text-gray-300">
                  VS
                </div>
                
                {/* Equipo Azul */}
                <div className="space-y-3 relative group/team1">
                  <div className="text-[10px] text-cyan-400 font-black uppercase tracking-widest text-center border-b border-cyan-500/20 pb-1 mb-2">Equipo 1</div>
                  {(() => {
                    const team1Players = playersInRoomData.filter(p => p.team === 1);
                    const myTeam = playersInRoomData.find(p => p.name === playerName)?.team;
                    const canJoin = team1Players.length < 2 && myTeam !== 1;

                    return (
                      <>
                        {[0, 1].map((slotIndex) => {
                          const p = team1Players[slotIndex];
                          return p ? (
                            <div key={slotIndex} className="bg-cyan-950/40 border border-cyan-500/30 p-2 rounded-xl flex flex-col items-center gap-2 animate-fade-in shadow-[0_0_15px_rgba(6,182,212,0.15)] relative overflow-hidden group">
                              <div className="absolute inset-0 bg-cyan-500/10 translate-y-full group-hover:translate-y-0 transition-transform" />
                              <div className="w-12 h-12 rounded-full border-2 border-cyan-400 p-0.5 relative">
                                <div className="absolute -top-1 -right-1 w-3 h-3 bg-cyan-400 rounded-full animate-ping" />
                                {p.avatar ? (
                                  <img 
                                    src={p.avatar} 
                                    alt={p.name} 
                                    className="w-full h-full rounded-full object-cover" 
                                    onError={(e) => {
                                      const target = e.target as HTMLImageElement;
                                      target.style.display = 'none';
                                      const parent = target.parentElement;
                                      if (parent && !parent.querySelector('.team1-fallback')) {
                                        const div = document.createElement('div');
                                        div.className = 'team1-fallback w-full h-full rounded-full bg-cyan-900 flex items-center justify-center text-cyan-200 font-black';
                                        div.textContent = p.name.charAt(0).toUpperCase();
                                        parent.appendChild(div);
                                      }
                                    }}
                                  />
                                ) : (
                                  <div className="w-full h-full rounded-full bg-cyan-900 flex items-center justify-center text-cyan-200 font-black">{p.name.charAt(0).toUpperCase()}</div>
                                )}
                              </div>
                              <span className="text-xs font-bold text-cyan-100 truncate w-full text-center relative z-10">{p.name}</span>
                            </div>
                          ) : (
                            <div key={`empty-${slotIndex}`} className="bg-white/[0.02] p-2 rounded-xl flex flex-col items-center gap-2 border border-dashed border-white/[0.08] opacity-50">
                              <div className="w-12 h-12 rounded-full border-2 border-dashed border-gray-600/50 flex items-center justify-center">
                                <span className="text-xl opacity-20">👤</span>
                              </div>
                              <span className="text-[10px] text-gray-500 font-medium">Esperando...</span>
                            </div>
                          );
                        })}
                        {canJoin && countdown === null && (
                          <button 
                            onClick={() => handleSwitchTeam(1)}
                            className="absolute -bottom-8 left-1/2 -translate-x-1/2 text-[10px] bg-cyan-500/20 hover:bg-cyan-500/40 text-cyan-300 border border-cyan-500/50 px-3 py-1 rounded-full font-bold transition-all opacity-0 group-hover/team1:opacity-100 group-hover/team1:-bottom-4 z-20 whitespace-nowrap"
                          >
                            Unirse al Equipo 1
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>

                {/* Equipo Rojo */}
                <div className="space-y-3 relative group/team2">
                  <div className="text-[10px] text-rose-400 font-black uppercase tracking-widest text-center border-b border-rose-500/20 pb-1 mb-2">Equipo 2</div>
                  {(() => {
                    const team2Players = playersInRoomData.filter(p => p.team === 2);
                    const myTeam = playersInRoomData.find(p => p.name === playerName)?.team;
                    const canJoin = team2Players.length < 2 && myTeam !== 2;

                    return (
                      <>
                        {[0, 1].map((slotIndex) => {
                          const p = team2Players[slotIndex];
                          return p ? (
                            <div key={slotIndex} className="bg-rose-950/40 border border-rose-500/30 p-2 rounded-xl flex flex-col items-center gap-2 animate-fade-in shadow-[0_0_15px_rgba(244,63,94,0.15)] relative overflow-hidden group">
                              <div className="absolute inset-0 bg-rose-500/10 translate-y-full group-hover:translate-y-0 transition-transform" />
                              <div className="w-12 h-12 rounded-full border-2 border-rose-400 p-0.5 relative">
                                <div className="absolute -top-1 -right-1 w-3 h-3 bg-rose-400 rounded-full animate-ping" />
                                {p.avatar ? (
                                  <img 
                                    src={p.avatar} 
                                    alt={p.name} 
                                    className="w-full h-full rounded-full object-cover" 
                                    onError={(e) => {
                                      const target = e.target as HTMLImageElement;
                                      target.style.display = 'none';
                                      const parent = target.parentElement;
                                      if (parent && !parent.querySelector('.team2-fallback')) {
                                        const div = document.createElement('div');
                                        div.className = 'team2-fallback w-full h-full rounded-full bg-rose-900 flex items-center justify-center text-rose-200 font-black';
                                        div.textContent = p.name.charAt(0).toUpperCase();
                                        parent.appendChild(div);
                                      }
                                    }}
                                  />
                                ) : (
                                  <div className="w-full h-full rounded-full bg-rose-900 flex items-center justify-center text-rose-200 font-black">{p.name.charAt(0).toUpperCase()}</div>
                                )}
                              </div>
                              <span className="text-xs font-bold text-rose-100 truncate w-full text-center relative z-10">{p.name}</span>
                            </div>
                          ) : (
                            <div key={`empty-${slotIndex}`} className="bg-white/[0.02] p-2 rounded-xl flex flex-col items-center gap-2 border border-dashed border-white/[0.08] opacity-50">
                              <div className="w-12 h-12 rounded-full border-2 border-dashed border-gray-600/50 flex items-center justify-center">
                                <span className="text-xl opacity-20">👤</span>
                              </div>
                              <span className="text-[10px] text-gray-500 font-medium">Esperando...</span>
                            </div>
                          );
                        })}
                        {canJoin && countdown === null && (
                          <button 
                            onClick={() => handleSwitchTeam(2)}
                            className="absolute -bottom-8 left-1/2 -translate-x-1/2 text-[10px] bg-rose-500/20 hover:bg-rose-500/40 text-rose-300 border border-rose-500/50 px-3 py-1 rounded-full font-bold transition-all opacity-0 group-hover/team2:opacity-100 group-hover/team2:-bottom-4 z-20 whitespace-nowrap"
                          >
                            Unirse al Equipo 2
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            ) : (
              // Layout 1v1 Estándar
              <div className="space-y-3">
                {playersInRoomData.map((p, i) => (
                  <div key={i} className="bg-casino-emerald/10 border border-casino-emerald/30 py-2 px-3 rounded-xl flex items-center gap-3 animate-slide-up shadow-[0_0_15px_rgba(16,185,129,0.1)]">
                    <div className="w-10 h-10 rounded-full border-2 border-casino-emerald p-0.5 shrink-0 relative">
                      <div className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-casino-emerald rounded-full animate-ping" />
                      {p.avatar ? (
                        <img 
                          src={p.avatar} 
                          alt={p.name} 
                          className="w-full h-full rounded-full object-cover" 
                          onError={(e) => {
                            const target = e.target as HTMLImageElement;
                            target.style.display = 'none';
                            const parent = target.parentElement;
                            if (parent && !parent.querySelector('.standard-room-fallback')) {
                              const div = document.createElement('div');
                              div.className = 'standard-room-fallback w-full h-full rounded-full bg-emerald-900 flex items-center justify-center text-emerald-200 font-black text-sm';
                              div.textContent = p.name.charAt(0).toUpperCase();
                              parent.appendChild(div);
                            }
                          }}
                        />
                      ) : (
                        <div className="w-full h-full rounded-full bg-emerald-900 flex items-center justify-center text-emerald-200 font-black text-sm">{p.name.charAt(0).toUpperCase()}</div>
                      )}
                    </div>
                    <span className="text-sm font-display font-bold text-emerald-100 truncate">{p.name}</span>
                  </div>
                ))}
                {Array.from({ length: 2 - playersInRoomData.length }).map((_, i) => (
                  <div key={`empty-${i}`} className="bg-white/[0.02] py-3 px-4 rounded-xl text-sm font-medium border border-dashed border-white/[0.08] text-gray-600 flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full border-2 border-dashed border-gray-600 flex items-center justify-center opacity-50">👤</div>
                    Esperando jugador...
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Loading indicator & Actions */}
          <div className="flex flex-col items-center gap-6">
            {countdown !== null ? (
              <div className="flex flex-col items-center gap-2">
                <div className="text-4xl font-black text-yellow-400 drop-shadow-[0_0_15px_rgba(250,204,21,0.8)] animate-ping relative">
                  {countdown > 0 ? countdown : '¡YA!'}
                  <div className="absolute inset-0 text-yellow-400 animate-pulse">{countdown > 0 ? countdown : '¡YA!'}</div>
                </div>
                <span className="text-sm font-bold text-yellow-200 uppercase tracking-widest">Iniciando Partida...</span>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-2 text-blue-400">
                <div className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" style={{ animationDelay: '0ms' }} />
                <div className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" style={{ animationDelay: '150ms' }} />
                <div className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" style={{ animationDelay: '300ms' }} />
                <span className="text-sm font-medium ml-2">Esperando a los demás jugadores...</span>
              </div>
            )}
            
            {playersInRoom.length === 1 && countdown === null && (
              <button 
                onClick={handleCancelRoom}
                className="px-6 py-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 hover:text-red-300 border border-red-500/30 hover:border-red-500/50 rounded-xl font-bold text-sm uppercase tracking-wider transition-all"
              >
                Cancelar Sala
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ─── Main 3-Column Layout ───
  return (
    <div className="flex h-screen overflow-hidden relative z-10 bg-slate-950">
      <div
        className="absolute inset-0 pointer-events-none opacity-35"
        style={{
          backgroundImage: `url(${mainMenuBg})`,
          backgroundPosition: 'center',
          backgroundSize: 'cover',
          backgroundRepeat: 'no-repeat',
        }}
      />
      <div className="absolute inset-0 pointer-events-none bg-[linear-gradient(180deg,rgba(2,6,23,0.82)_0%,rgba(2,6,23,0.7)_45%,rgba(2,6,23,0.9)_100%)]" />
      {/* Ambient background orbs */}
      <div className="ambient-orb ambient-orb-gold w-[400px] h-[400px] -top-40 -left-20 motion-reduce:animate-none" />
      <div className="ambient-orb ambient-orb-emerald w-[300px] h-[300px] bottom-20 right-10 motion-reduce:animate-none" />

      {/* ═════ DESKTOP SIDEBAR ═════ */}
      <Sidebar 
        activeTab={desktopTab} 
        onTabChange={setDesktopTab} 
        isAdmin={profile?.is_admin}
        isCollapsed={leftCollapsed}
        onToggleCollapse={() => setLeftCollapsed(!leftCollapsed)}
      />

      {/* Hamburger button on desktop */}
      <motion.button
        animate={{ left: leftCollapsed ? 16 : 272 }}
        transition={{ type: 'spring', damping: 25, stiffness: 200 }}
        onClick={() => setLeftCollapsed(!leftCollapsed)}
        className="hidden lg:flex fixed top-6 z-50 p-3 rounded-xl bg-slate-900/80 backdrop-blur-md border border-white/5 text-slate-300 hover:text-white transition-colors shadow-2xl hover:scale-105"
        aria-label={leftCollapsed ? "Expandir menú lateral" : "Colapsar menú lateral"}
      >
        {leftCollapsed ? <Menu className="w-5 h-5" /> : <X className="w-5 h-5" />}
      </motion.button>

      {/* Global Audio & Music Mixer on desktop */}
      <div className="hidden lg:flex fixed top-6 right-6 z-50">
        <AudioControlButton />
      </div>

      {/* ═════ MAIN CONTENT AREA ═════ */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative z-10">
        
        {/* ═════ MOBILE TOP HEADER ═════ */}
        <div className="lg:hidden">
          <TopNavbar
            appNotifications={appNotifications}
            unreadCount={unreadCount}
            onMarkAllAsRead={markAllAsRead}
            onMarkAsRead={markNotificationAsRead}
            onChallengeClick={setActiveGameInvitation}
            onDeleteRead={deleteReadNotifications}
            onDeleteNotification={deleteNotification}
            activeTab={desktopTab}
            onTabChange={setDesktopTab}
            leftCollapsed={leftCollapsed}
            rightCollapsed={rightCollapsed}
            onToggleLeft={() => setLeftCollapsed(v => !v)}
            onToggleRight={() => setRightCollapsed(v => !v)}
            isAdmin={profile?.is_admin}
          />
        </div>

        <main className="flex-1 overflow-y-auto pb-20 lg:pb-0 custom-scrollbar relative z-10">
          <div className="mx-auto p-4 md:p-6 lg:p-8 max-w-7xl space-y-6">

          {/* ═══ MOBILE TAB CONTENT ═══ */}
          <div className="lg:hidden">
            {mobileTab === 'social' && (
              <div className="space-y-4 animate-fade-in">
                <SocialPanel />
              </div>
            )}
            {mobileTab === 'stats' && (
              <div className="space-y-4 animate-fade-in pb-4">
                <h3 className="section-header">📊 Estadísticas</h3>
                <QuickStats />
                <h3 className="section-header">🎯 Misiones Diarias</h3>
                <DailyQuests />
                <h3 className="section-header">📜 Historial de Partidas</h3>
                <ProfileHistory />
                <h3 className="section-header">🏅 Logros Recientes</h3>
                <RecentAchievements />
                <div className="mt-4 p-4 rounded-2xl bg-emerald-950/35 border border-emerald-400/30 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white">App Oficial Android (APK)</div>
                    <div className="text-xs text-emerald-200/80">
                      {APK_VERSION} · {APK_SIZE_LABEL} · Notificaciones push y audio nativo
                    </div>
                  </div>
                  <a
                    href={APK_DOWNLOAD_URL}
                    download={APK_FILENAME}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs uppercase tracking-wide shrink-0 transition-colors"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    <span>Descargar</span>
                  </a>
                </div>
              </div>
            )}
            {mobileTab === 'events' && (
              <div className="animate-fade-in bg-slate-900/50 backdrop-blur-md rounded-3xl border border-white/10 shadow-2xl p-4">
                <EventsPage />
              </div>
            )}
            {mobileTab === 'store' && (
              <div className="animate-fade-in bg-slate-900/50 backdrop-blur-md rounded-3xl border border-white/10 shadow-2xl p-4">
                <Store />
              </div>
            )}
            {mobileTab === 'admin' && profile?.is_admin && (
              <div className="animate-fade-in bg-slate-900/50 backdrop-blur-md rounded-3xl border border-white/10 shadow-2xl p-4">
                <AdminPanel />
              </div>
            )}
          </div>

          {/* ═══ DESKTOP TAB CONTENT ═══ */}
          <div className="hidden lg:block">
            {desktopTab === 'social' && (
              <div className="animate-fade-in max-w-2xl mx-auto">
                <SocialPanel />
              </div>
            )}
            {desktopTab === 'stats' && (
              <div className="animate-fade-in space-y-6 max-w-4xl mx-auto">
                <h3 className="section-header">📊 Estadísticas</h3>
                <QuickStats />
                
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <h3 className="section-header">🎯 Misiones Diarias</h3>
                    <DailyQuests />
                  </div>
                  <div>
                    <h3 className="section-header">🏅 Logros Recientes</h3>
                    <RecentAchievements />
                  </div>
                </div>

                <h3 className="section-header">📜 Historial de Partidas</h3>
                <ProfileHistory />
              </div>
            )}
            {desktopTab === 'events' && (
              <div className="animate-fade-in bg-slate-900/50 backdrop-blur-md rounded-3xl border border-white/10 shadow-2xl p-6">
                <EventsPage />
              </div>
            )}
            {desktopTab === 'store' && (
              <div className="animate-fade-in bg-slate-900/50 backdrop-blur-md rounded-3xl border border-white/10 shadow-2xl p-6">
                <Store />
              </div>
            )}
            {desktopTab === 'admin' && profile?.is_admin && (
              <div className="animate-fade-in bg-slate-900/50 backdrop-blur-md rounded-3xl border border-white/10 shadow-2xl p-6">
                <AdminPanel />
              </div>
            )}
          </div>

          {/* ═══ LOBBY CONTENT (mobile lobby tab + desktop 'all' tab) ═══ */}
          <div className={`space-y-4 md:space-y-8 ${mobileTab === 'lobby' ? 'block animate-fade-in' : 'hidden'} ${desktopTab === 'all' ? 'lg:block' : 'lg:hidden'}`}>
            {/* Mobile-only Big Logo in Lobby */}
            <div className="text-center pt-4 pb-2 lg:hidden">
              <div className="flex items-center justify-center gap-2">
                <img src={brand21Icon} alt="Kasino21 icono" className="w-9 h-9 rounded-lg object-cover border border-casino-gold/30" />
                <h1 className="text-4xl font-display font-black text-transparent bg-clip-text bg-gradient-to-b from-casino-gold via-casino-gold-dark to-yellow-800 drop-shadow-lg animate-fade-in select-none">
                  KASINO21
                </h1>
              </div>
              <p className="text-gray-500 text-[10px] mt-1 uppercase tracking-[0.3em] font-bold">
                Juego de cartas competitivo
              </p>
            </div>

            {/* ─── Lobby Music Selector ─── */}
            <div className="max-w-sm mx-auto">
              <LobbyMusicSelector />
            </div>

          {/* Error */}
          {error && (
            <div className="bg-red-500/10 text-red-400 p-3 rounded-xl text-center text-sm border border-red-500/20 animate-slide-down font-medium">
              {error}
            </div>
          )}

          {/* Tournament Notification */}
          {pendingTournamentMatch && (
            <div className="bg-casino-gold/10 text-casino-gold p-3 rounded-xl text-center text-sm border border-casino-gold/30 animate-slide-down font-medium cursor-pointer hover:bg-casino-gold/20 transition-colors"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('join_game_from_invite', {
                  detail: { roomId: pendingTournamentMatch.gameRoomId, isTournament: true, isSpectator: false }
                }));
                setPendingTournamentMatch(null);
              }}
            >
              <span className="mr-1">🏆</span>
              ¡Avanzaste a la siguiente ronda! — Haz clic para unirte a tu partida
            </div>
          )}

          {tournamentLiveNotice && (
            <button
              type="button"
              onClick={() => {
                const targetId = tournamentLiveNotice.eventId;
                setTournamentLiveNotice(null);
                if (targetId) {
                  try {
                    sessionStorage.setItem('casino21_open_tournament_id', targetId);
                  } catch {}
                }
                setMobileTab('events');
                setDesktopTab('events');
                setTimeout(() => {
                  window.dispatchEvent(new CustomEvent('open_tournament_bracket', { detail: { eventId: targetId } }));
                }, 80);
              }}
              className="w-full bg-slate-900/90 text-casino-gold p-3 rounded-xl text-center text-sm border border-casino-gold/40 animate-slide-down font-bold cursor-pointer hover:bg-slate-800 transition-colors focus-visible:ring-2 focus-visible:ring-casino-gold focus-visible:outline-none"
            >
              {tournamentLiveNotice.text}
            </button>
          )}

          {/* Tournament Invite Notification */}
          {pendingTournamentInvite && (
            <div
              className="bg-emerald-950/90 text-emerald-200 p-3.5 rounded-2xl text-sm border border-emerald-400/50 animate-slide-down font-bold cursor-pointer hover:bg-emerald-900/80 transition-colors flex flex-col sm:flex-row items-center justify-between gap-3 shadow-lg"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('join_game_from_invite', {
                  detail: { roomId: pendingTournamentInvite.roomId, isTournament: true, isSpectator: false }
                }));
                setPendingTournamentInvite(null);
              }}
            >
              <div className="flex items-center gap-2.5 text-left">
                <span className="text-lg shrink-0">⚔️</span>
                <span>
                  {pendingTournamentInvite.isSenderWaiting
                    ? `¡${pendingTournamentInvite.senderName} ya te está esperando en la mesa${pendingTournamentInvite.roundName ? ` (${pendingTournamentInvite.roundName})` : ''} de "${pendingTournamentInvite.eventTitle}"!`
                    : `¡${pendingTournamentInvite.senderName} te llama a jugar tu cruce${pendingTournamentInvite.roundName ? ` de ${pendingTournamentInvite.roundName}` : ''} en "${pendingTournamentInvite.eventTitle}"!`}
                </span>
              </div>
              <span className="shrink-0 px-3.5 py-1.5 rounded-xl bg-emerald-400 text-black text-xs font-black uppercase tracking-wider">
                Entrar a Jugar →
              </span>
            </div>
          )}

          {/* ─── Matchmaking Overlay (FASE 8) ─── */}
          {isMatchmaking && !matchFound && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#020617]/95 backdrop-blur-md p-6 text-center animate-fade-in">
              <div className="space-y-6">
                <div className="relative w-24 h-24 mx-auto">
                  <div className="absolute inset-0 border-4 border-t-casino-gold border-r-casino-gold border-b-transparent border-l-transparent rounded-full animate-spin"></div>
                  <div className="absolute inset-2 border-4 border-t-transparent border-r-transparent border-b-casino-emerald border-l-casino-emerald rounded-full animate-spin-reverse"></div>
                  <div className="absolute inset-0 flex items-center justify-center text-2xl">⚔️</div>
                </div>
                <div>
                  <h3 className="text-2xl font-display font-black text-casino-gold uppercase tracking-widest animate-pulse">
                    Buscando Oponente
                  </h3>
                  <p className="text-gray-400 mt-2 font-mono text-xl">{formatTime(matchmakingTime)}</p>
                  <p className="text-gray-500 text-xs mt-1 uppercase tracking-widest">Rango Expandido +/- {50 + Math.min(Math.floor(matchmakingTime / 5) * 50, 500)} ELO</p>
                </div>
                <button 
                  onClick={cancelMatchmaking}
                  className="px-6 py-2 border border-red-500/30 text-red-400 rounded-full text-xs font-bold uppercase tracking-widest hover:bg-red-500/10 transition-colors bg-transparent"
                >
                  Cancelar Búsqueda
                </button>
              </div>
            </div>
          )}

          {matchFound && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-casino-gold/10 backdrop-blur-md p-6 text-center animate-scale-up">
              <div className="space-y-4 bg-black/60 p-8 rounded-3xl border border-casino-gold/30 shadow-[0_0_50px_rgba(251,191,36,0.3)]">
                <h3 className="text-4xl font-display font-black text-white uppercase tracking-widest text-shadow-gold animate-bounce" style={{ textShadow: '0 0 10px rgba(251,191,36,0.8)' }}>
                  ¡PARTIDA ENCONTRADA!
                </h3>
                <div className="flex items-center justify-center gap-6 mt-6">
                  <div className="text-right">
                    <p className="font-bold text-lg text-casino-gold">{matchFound.players[0].name}</p>
                    <p className="text-xs text-gray-400">{matchFound.players[0].elo} ELO</p>
                  </div>
                  <div className="text-3xl animate-pulse">VS</div>
                  <div className="text-left">
                    <p className="font-bold text-lg text-casino-gold">{matchFound.players[1].name}</p>
                    <p className="text-xs text-gray-400">{matchFound.players[1].elo} ELO</p>
                  </div>
                </div>
                <p className="text-gray-400 text-sm mt-4">Iniciando en breve...</p>
              </div>
            </div>
          )}
          {/* ─── FIN MATCHMAKING OVERLAY ─── */}

          <TournamentLobbyBanner
            onOpenEvents={(targetEventId) => {
              if (targetEventId) {
                try {
                  sessionStorage.setItem('casino21_open_tournament_id', targetEventId);
                } catch {}
              }
              setMobileTab('events');
              setDesktopTab('events');
              if (targetEventId) {
                setTimeout(() => {
                  window.dispatchEvent(
                    new CustomEvent('open_tournament_bracket', { detail: { eventId: targetEventId } })
                  );
                }, 80);
              }
            }}
          />

          {/* ─── NEW GAME MODE CARDS (FASE 12) ─── */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-slide-up">
            
            {/* Ranked Card */}
            <button 
              onClick={startMatchmaking}
              className="group relative overflow-hidden rounded-3xl border border-casino-gold/30 hover:border-casino-gold transition-all duration-500 transform hover:-translate-y-2 shadow-[0_10px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_20px_50px_rgba(251,191,36,0.3)] text-left flex flex-col h-44 md:h-64"
            >
              <div className="absolute inset-0 bg-gradient-to-br from-yellow-900/40 to-black/80 z-0"></div>
              <div className="absolute -bottom-10 -right-10 w-48 h-48 bg-casino-gold/20 rounded-full blur-3xl group-hover:bg-casino-gold/30 transition-colors z-0"></div>
              
              <div className="relative z-10 p-6 flex flex-col h-full">
                <div className="text-4xl mb-4 drop-shadow-[0_0_15px_rgba(251,191,36,0.8)] animate-pulse">⚔️</div>
                <h3 className="font-display font-black text-3xl text-white uppercase tracking-widest mt-auto mb-1 group-hover:text-casino-gold transition-colors">
                  RANKED
                </h3>
                <p className="text-gray-400 text-sm font-medium">1vs1 Competitivo por ELO</p>
                
                <div className="absolute top-6 right-6 bg-casino-gold text-black text-[10px] font-black px-3 py-1 rounded-full uppercase tracking-widest shadow-[0_0_15px_rgba(251,191,36,0.5)]">
                  JUGAR
                </div>
              </div>
            </button>

            {/* Custom / Friend Room Card */}
            <div className="flex flex-col gap-3 sm:gap-4">
              <button 
                onClick={handleCreateRoomClick}
                className="flex-1 group relative overflow-hidden rounded-2xl border border-blue-500/30 hover:border-blue-500 transition-all duration-500 transform hover:-translate-y-1 shadow-[0_10px_20px_rgba(0,0,0,0.5)] hover:shadow-[0_10px_30px_rgba(59,130,246,0.2)] text-left"
              >
                <div className="absolute inset-0 bg-gradient-to-r from-blue-900/30 to-black/80 z-0"></div>
                <div className="relative z-10 p-5 flex items-center gap-4 h-full">
                  <div className="text-3xl drop-shadow-[0_0_10px_rgba(59,130,246,0.6)]">👥</div>
                  <div>
                    <h3 className="font-display font-black text-xl text-white uppercase tracking-wider group-hover:text-blue-400 transition-colors">
                      CREAR SALA
                    </h3>
                    <p className="text-gray-400 text-xs">Juega con amigos (1v1 / 2v2)</p>
                  </div>
                </div>
              </button>

              <div className="flex-1 relative overflow-hidden rounded-2xl border border-white/10 bg-black/40 backdrop-blur-md p-5 flex flex-col justify-center gap-3">
                <label htmlFor="join-room-code-input" className="text-[10px] uppercase tracking-widest font-bold text-gray-500 cursor-pointer">Unirse a Sala</label>
                <div className="flex gap-2">
                  <input 
                    id="join-room-code-input"
                    aria-label="Código de sala para unirse"
                    type="text" 
                    value={roomIdInput} 
                    onChange={e => setRoomIdInput(e.target.value.toUpperCase())} 
                    onKeyDown={e => { if (e.key === 'Enter') handleJoinRoom(); }}
                    className="flex-1 min-w-0 bg-black/60 border border-white/10 rounded-xl px-4 py-3 text-center font-mono text-lg uppercase tracking-widest placeholder:text-xs placeholder:normal-case placeholder:tracking-normal focus:border-blue-500/50 outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none text-white transition-colors" 
                    placeholder="Código..."
                    maxLength={6}
                  />
                  <button 
                    onClick={handleJoinRoom}
                    className="px-6 py-3 shrink-0 bg-blue-500/20 hover:bg-blue-500/40 text-blue-400 hover:text-white border border-blue-500/30 hover:border-blue-500/60 rounded-xl font-black text-sm uppercase tracking-wider transition-all focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none"
                  >
                    IR
                  </button>
                </div>
              </div>

              {/* VS BOT Cards — Difficulty Selection */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
                {[
                  { key: 'easy' as const, label: 'Fácil', emoji: '💡', color: 'emerald', desc: 'Guía / Tutorial' },
                  { key: 'medium' as const, label: 'Medio', emoji: '🧠', color: 'amber', desc: 'Desafiante' },
                  { key: 'hard' as const, label: 'Difícil', emoji: '👑', color: 'rose', desc: 'Sin piedad' },
                  { key: 'expert' as const, label: 'Experto', emoji: '⚜️', color: 'violet', desc: 'Imposible' },
                ].map(({ key, label, emoji, color, desc }) => {
                  const colorMap: Record<string, { border: string, borderHover: string, bg: string, text: string, badge: string, shadow: string }> = {
                    emerald: { border: 'border-emerald-500/30', borderHover: 'hover:border-emerald-500', bg: 'from-emerald-900/30', text: 'group-hover:text-emerald-400', badge: 'bg-emerald-500/20 text-emerald-400', shadow: 'hover:shadow-[0_10px_30px_rgba(16,185,129,0.2)]' },
                    amber:   { border: 'border-amber-500/30',   borderHover: 'hover:border-amber-500',   bg: 'from-amber-900/30',   text: 'group-hover:text-amber-400',   badge: 'bg-amber-500/20 text-amber-400',   shadow: 'hover:shadow-[0_10px_30px_rgba(245,158,11,0.2)]' },
                    rose:    { border: 'border-rose-500/30',    borderHover: 'hover:border-rose-500',    bg: 'from-rose-900/30',    text: 'group-hover:text-rose-400',    badge: 'bg-rose-500/20 text-rose-400',    shadow: 'hover:shadow-[0_10px_30px_rgba(244,63,94,0.2)]' },
                    violet:  { border: 'border-violet-500/30',  borderHover: 'hover:border-violet-500',  bg: 'from-violet-900/30',  text: 'group-hover:text-violet-400',  badge: 'bg-violet-500/20 text-violet-400',  shadow: 'hover:shadow-[0_10px_30px_rgba(139,92,246,0.2)]' },
                  };
                  const c = colorMap[color];
                  return (
                    <button
                      key={key}
                      onClick={() => handlePlayVsBot(key)}
                      className={`group relative overflow-hidden rounded-xl sm:rounded-2xl border ${c.border} ${c.borderHover} transition-all duration-500 transform hover:-translate-y-1 shadow-[0_10px_20px_rgba(0,0,0,0.5)] ${c.shadow} text-left`}
                    >
                      <div className={`absolute inset-0 bg-gradient-to-r ${c.bg} to-black/80 z-0`}></div>
                      <div className="relative z-10 p-2.5 sm:p-4 flex flex-col items-center gap-1 sm:gap-2 h-full">
                        <div className="text-xl sm:text-2xl drop-shadow-lg">{emoji}</div>
                        <h3 className={`font-display font-black text-[11px] sm:text-sm text-white uppercase tracking-wider ${c.text} transition-colors`}>
                          {label}
                        </h3>
                        <p className="text-gray-500 text-[9px] sm:text-[10px] text-center hidden sm:block">{desc}</p>
                        <div className={`${c.badge} text-[7px] sm:text-[8px] font-black px-1.5 sm:px-2 py-0.5 rounded-full uppercase tracking-widest mt-auto`}>
                          VS BOT
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

          </div>

            {/* ─── Events & Tournaments Section ─── */}
            <div className="animate-slide-up" style={{ animationDelay: '200ms' }}>
              <EventsPage />
            </div>

            {/* Bottom spacing */}
            <div className="h-6" />
          </div>
          {/* ═══ END LOBBY CONTENT ═══ */}

          <footer className="mt-12 pb-12 text-center space-y-4 opacity-50 hover:opacity-100 transition-opacity">
            <div className="flex flex-wrap justify-center gap-x-8 gap-y-2">
              <a href="/terms" className="text-[10px] font-bold uppercase tracking-widest text-gray-400 hover:text-casino-gold transition-colors">Términos de Servicio</a>
              <a href="/privacy" className="text-[10px] font-bold uppercase tracking-widest text-gray-400 hover:text-casino-gold transition-colors">Política de Privacidad</a>
              <a href="/cookies" className="text-[10px] font-bold uppercase tracking-widest text-gray-400 hover:text-casino-gold transition-colors">Política de Cookies</a>
              <a href="/como-jugar" className="text-[10px] font-bold uppercase tracking-widest text-gray-400 hover:text-casino-gold transition-colors">Cómo Jugar</a>
            </div>
            <p className="text-[10px] text-gray-600 uppercase tracking-[0.2em] font-medium">
              © 2026 KASINO21 • TODOS LOS DERECHOS RESERVADOS
            </p>
          </footer>
        </div>
      </main>

      {/* ═════ MOBILE BOTTOM NAVIGATION ═════ */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 glass-panel-strong border-t border-white/[0.05] flex justify-around items-center p-3 px-6 z-50">
        <button 
          onClick={() => setMobileTab('social')}
          className={`flex flex-col items-center gap-1 transition-colors relative ${mobileTab === 'social' ? 'text-casino-gold' : 'text-gray-300 hover:text-white'}`}
        >
          <span className="text-xl">👥</span>
          <span className="text-[10px] font-bold uppercase tracking-wider">Social</span>
          {totalPending > 0 && (
            <span className="absolute -top-1 -right-2 bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full animate-bounce">
              {totalPending}
            </span>
          )}
        </button>
        <button 
          onClick={() => setMobileTab('lobby')}
          className={`flex flex-col items-center gap-1 transition-colors ${mobileTab === 'lobby' ? 'text-casino-gold' : 'text-gray-300 hover:text-white'}`}
        >
          <span className="text-xl">🎲</span>
          <span className="text-[10px] font-bold uppercase tracking-wider">Lobby</span>
        </button>
        <button 
          onClick={() => setMobileTab('events')}
          className={`flex flex-col items-center gap-1 transition-colors ${mobileTab === 'events' ? 'text-casino-gold' : 'text-gray-300 hover:text-white'}`}
        >
          <span className="text-xl">📅</span>
          <span className="text-[10px] font-bold uppercase tracking-wider">Eventos</span>
        </button>
        <button 
          onClick={() => setMobileTab('stats')}
          className={`flex flex-col items-center gap-1 transition-colors ${mobileTab === 'stats' ? 'text-casino-gold' : 'text-gray-300 hover:text-white'}`}
        >
          <span className="text-xl">📊</span>
          <span className="text-[10px] font-bold uppercase tracking-wider">Stats</span>
        </button>
        <button 
          onClick={() => setMobileTab('store')}
          className={`flex flex-col items-center gap-1 transition-colors ${mobileTab === 'store' ? 'text-purple-400' : 'text-gray-300 hover:text-white'}`}
        >
          <span className="text-xl">🏪</span>
          <span className="text-[10px] font-bold uppercase tracking-wider">Tienda</span>
        </button>
        {profile?.is_admin && (
          <button 
            onClick={() => setMobileTab('admin')}
            className={`flex flex-col items-center gap-1 transition-colors ${mobileTab === 'admin' ? 'text-casino-gold' : 'text-gray-300 hover:text-white'}`}
          >
            <span className="text-xl">🛡️</span>
            <span className="text-[10px] font-bold uppercase tracking-wider">Admin</span>
          </button>
        )}
      </div>

      {/* Global Toast Notification */}
      {toast && (
        <NotificationToast 
          toast={toast}
          onDismiss={dismissToast}
          onGameInviteAccept={(invitationId, roomId) => handleGameInvite(invitationId, roomId, 'accepted')}
          onGameInviteReject={(invitationId) => handleGameInvite(invitationId, null, 'rejected')}
        />
      )}

      {/* Persistence Game Challenge Modal */}
      {activeGameInvitation && (
        <GameInvitationModal 
          invite={activeGameInvitation}
          onAccept={(invId, rId) => handleGameInvite(invId, rId, 'accepted')}
          onReject={(invId) => handleGameInvite(invId, null, 'rejected')}
          onClose={() => setActiveGameInvitation(null)}
        />
      )}

      {/* Forzar Username Modal */}
      <WelcomeModal />

      {/* ─── Modal Crear Sala (Apuesta y Modo) ─── */}
      {showBetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div 
            ref={betModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="config-sala-title"
            className="bg-slate-900/90 border border-blue-500/30 shadow-[0_0_50px_rgba(59,130,246,0.15)] rounded-3xl p-6 w-full max-w-md relative overflow-hidden"
          >
            {/* Ambient Background */}
            <div className="absolute -top-20 -right-20 w-40 h-40 bg-blue-500/20 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute -bottom-20 -left-20 w-40 h-40 bg-purple-500/20 rounded-full blur-3xl pointer-events-none" />

            <button 
              onClick={() => setShowBetModal(false)}
              aria-label="Cerrar modal de configuración"
              className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-white transition-all z-10 focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none"
            >
              ✕
            </button>
            
            <div className="flex items-center gap-3 mb-6 relative z-10">
              <div className="w-10 h-10 rounded-xl bg-blue-500/20 flex items-center justify-center border border-blue-500/30 text-xl">
                ⚙️
              </div>
              <h3 id="config-sala-title" className="font-display font-black text-xl text-white uppercase tracking-widest">Configurar Sala</h3>
            </div>
            
            {/* ─── Selección de Modo ─── */}
            <div className="mb-6 relative z-10">
              <label className="block text-xs uppercase text-gray-400 font-bold mb-3 tracking-widest">1. Modo de Juego</label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={() => setRoomMode('1v1')}
                  className={`relative overflow-hidden p-4 rounded-2xl border transition-all duration-300 flex flex-col items-center gap-2 focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none ${
                    roomMode === '1v1'
                      ? 'bg-blue-500/20 border-blue-500 shadow-[0_0_20px_rgba(59,130,246,0.2)] scale-[1.02]'
                      : 'bg-black/40 border-white/10 text-gray-300 hover:border-blue-500/30 hover:bg-blue-500/5 hover:text-white'
                  }`}
                >
                  <div className={`text-3xl transition-transform duration-300 ${roomMode === '1v1' ? 'scale-110 drop-shadow-[0_0_10px_rgba(59,130,246,0.8)]' : 'grayscale opacity-50'}`}>
                    ⚔️
                  </div>
                  <span className={`font-black uppercase tracking-widest text-sm ${roomMode === '1v1' ? 'text-blue-400' : 'text-gray-300'}`}>
                    1 vs 1
                  </span>
                </button>

                <button
                  onClick={() => setRoomMode('2v2')}
                  className={`relative overflow-hidden p-4 rounded-2xl border transition-all duration-300 flex flex-col items-center gap-2 focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:outline-none ${
                    roomMode === '2v2'
                      ? 'bg-purple-500/20 border-purple-500 shadow-[0_0_20px_rgba(168,85,247,0.2)] scale-[1.02]'
                      : 'bg-black/40 border-white/10 text-gray-300 hover:border-purple-500/30 hover:bg-purple-500/5 hover:text-white'
                  }`}
                >
                  <div className={`text-3xl transition-transform duration-300 ${roomMode === '2v2' ? 'scale-110 drop-shadow-[0_0_10px_rgba(168,85,247,0.8)]' : 'grayscale opacity-50'}`}>
                    🤝
                  </div>
                  <span className={`font-black uppercase tracking-widest text-sm ${roomMode === '2v2' ? 'text-purple-400' : 'text-gray-300'}`}>
                    2 vs 2
                  </span>
                </button>
              </div>
            </div>

            {/* ─── Selección de Apuesta ─── */}
            <div className="mb-8 relative z-10">
              <label className="block text-xs uppercase text-gray-400 font-bold mb-3 tracking-widest">2. Apuesta (Opcional)</label>
              
              <div className="grid grid-cols-3 gap-2 mb-3">
                {[0, 10, 50, 100, 500, 1000].map(amount => (
                  <button
                    key={amount}
                    onClick={() => setBetAmount(amount)}
                    className={`py-2.5 rounded-xl border text-sm font-black transition-all focus-visible:ring-2 focus-visible:ring-yellow-400 focus-visible:outline-none ${
                      betAmount === amount 
                        ? 'bg-yellow-500/20 border-yellow-500 text-yellow-400 shadow-[0_0_15px_rgba(234,179,8,0.2)] scale-[1.02]' 
                        : 'bg-black/40 border-white/10 text-gray-400 hover:bg-white/5 hover:border-yellow-500/30'
                    }`}
                  >
                    {amount === 0 ? 'GRATIS' : `🪙 ${amount}`}
                  </button>
                ))}
              </div>

              <div className="relative">
                <label htmlFor="custom-bet-amount-input" className="sr-only">Monto de apuesta personalizado</label>
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-yellow-500">
                  🪙
                </div>
                <input 
                  id="custom-bet-amount-input"
                  aria-label="Monto de apuesta personalizado"
                  type="number" 
                  min={0}
                  value={betAmount || ''}
                  onChange={e => setBetAmount(parseInt(e.target.value) || 0)}
                  placeholder="Monto personalizado..."
                  className="w-full bg-black/40 border border-white/10 rounded-xl pl-10 pr-4 py-3 text-yellow-400 font-bold focus:border-yellow-500/50 focus:bg-yellow-500/5 outline-none focus-visible:ring-2 focus-visible:ring-yellow-500/50 focus-visible:outline-none transition-colors placeholder:text-gray-600"
                />
              </div>
            </div>

            <button 
              onClick={handleCreateRoomConfirm}
              className="relative w-full py-4 rounded-xl font-black text-lg uppercase tracking-widest overflow-hidden group transition-transform hover:scale-[1.02] shadow-[0_10px_20px_rgba(0,0,0,0.5)] focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none"
            >
              <div className="absolute inset-0 bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-500 group-hover:from-blue-500 group-hover:via-cyan-400 group-hover:to-blue-400 transition-colors" />
              <div className="relative z-10 text-white flex items-center justify-center gap-2">
                <span>Crear y Esperar</span>
                <span className="text-xl group-hover:translate-x-1 transition-transform">→</span>
              </div>
            </button>
          </div>
        </div>
      )}
      </div>

      {tournamentRewardModal && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in"
          onClick={() => setTournamentRewardModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="tournament-reward-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-slate-900 border border-casino-gold/40 p-7 text-center shadow-[0_20px_60px_rgba(0,0,0,0.7)] space-y-5"
          >
            <div className="w-20 h-20 mx-auto rounded-2xl bg-casino-gold/15 border border-casino-gold/40 flex items-center justify-center text-4xl">
              {tournamentRewardModal.place === 1
                ? '🥇'
                : tournamentRewardModal.place === 2
                ? '🥈'
                : tournamentRewardModal.place <= 4
                ? '🥉'
                : '🎖️'}
            </div>

            <div>
              <p className="text-xs font-black uppercase tracking-widest text-casino-gold">
                {tournamentRewardModal.place === 1
                  ? '¡Campeón del Torneo!'
                  : tournamentRewardModal.place === 2
                  ? '¡Subcampeón del Torneo!'
                  : tournamentRewardModal.place <= 4
                  ? `¡Semifinalista · Puesto #${tournamentRewardModal.place}!`
                  : `Torneo Finalizado · Puesto #${tournamentRewardModal.place}`}
              </p>
              <h3 id="tournament-reward-modal-title" className="text-2xl font-black text-white mt-1">
                {tournamentRewardModal.eventTitle}
              </h3>
            </div>

            <div className="grid grid-cols-2 gap-3 bg-black/40 p-4 rounded-2xl border border-white/10">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300">Monedas</p>
                <p className="text-xl font-black text-casino-gold mt-0.5">
                  +{tournamentRewardModal.coinsAwarded.toLocaleString()} 🪙
                </p>
              </div>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300">Experiencia</p>
                <p className="text-xl font-black text-emerald-300 mt-0.5">
                  +{tournamentRewardModal.xpAwarded.toLocaleString()} XP
                </p>
              </div>
            </div>

            {tournamentRewardModal.itemAwardedId && (
              <div className="px-4 py-3 rounded-xl bg-purple-500/15 border border-purple-400/30 text-purple-200 text-xs font-bold">
                ✨ ¡Desbloqueaste la recompensa cosmética exclusiva del torneo en tu inventario!
              </div>
            )}

            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  const evId = tournamentRewardModal.eventId;
                  setTournamentRewardModal(null);
                  if (evId) {
                    try {
                      sessionStorage.setItem('casino21_open_tournament_id', evId);
                    } catch {}
                  }
                  setMobileTab('events');
                  setDesktopTab('events');
                  setTimeout(() => {
                    window.dispatchEvent(new CustomEvent('open_tournament_bracket', { detail: { eventId: evId } }));
                  }, 80);
                }}
                className="flex-1 py-3 rounded-xl text-xs font-bold uppercase tracking-wider bg-white/10 hover:bg-white/15 text-white border border-white/10 transition-colors focus-visible:ring-2 focus-visible:ring-casino-gold focus-visible:outline-none"
              >
                Ver Podio
              </button>
              <button
                type="button"
                onClick={() => setTournamentRewardModal(null)}
                className="flex-1 py-3 rounded-xl text-xs font-black uppercase tracking-wider bg-casino-gold hover:bg-yellow-400 text-black transition-colors focus-visible:ring-2 focus-visible:ring-casino-gold focus-visible:outline-none"
              >
                Continuar
              </button>
            </div>
          </div>
        </div>
      )}

      <ReferralModal
        isOpen={isReferralModalOpen}
        onClose={() => setIsReferralModalOpen(false)}
      />
    </div>
  );
}
