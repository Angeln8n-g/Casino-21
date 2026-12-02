import React, { createContext, useContext, useState, ReactNode, useCallback } from 'react';
import { GameState } from '../../domain/game-state';
import { GameMode } from '../../domain/types';
import { Action } from '../../application/action-validator';
import { socketService } from '../services/socket';

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  isSpectator: boolean;
  isSystem?: boolean;
}

interface GameContextType {
  gameState: GameState | null;
  setGameState: (state: GameState) => void;
  localPlayerId: string | null;
  setLocalPlayerId: (id: string) => void;
  playCard: (action: Action) => void;
  error: string | null;
  clearError: () => void;
  continueToNextRound: () => void;
  timeRemaining: number;
  disconnectionMessage: string | null;
  chatMessages: ChatMessage[];
  sendMessage: (roomId: string, text: string) => void;
  abandonMatch: (roomId: string) => void;
  matchAbandonedData: { winnerId: string, coinsEarned: number, eloEarned: number } | null;
  statsData: { eloChange: number; coinsEarned: number; xpGained: number; isWinner: boolean } | null;
  scoringTimeoutReady: string[];
  claimRoundVictory: (roomId: string) => void;
  rematchStatus: { acceptedPlayers: string[]; maxPlayers: number } | null;
  requestRematch: (roomId: string) => void;
}

const GameContext = createContext<GameContextType | undefined>(undefined);

export function GameProvider({ children }: { children: ReactNode }) {
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [localPlayerId, setLocalPlayerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [timeRemaining, setTimeRemaining] = useState<number>(30000);
  const [disconnectionMessage, setDisconnectionMessage] = useState<string | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [matchAbandonedData, setMatchAbandonedData] = useState<{ winnerId: string, coinsEarned: number, eloEarned: number } | null>(null);
  const [statsData, setStatsData] = useState<{ eloChange: number; coinsEarned: number; xpGained: number; isWinner: boolean } | null>(null);
  const [scoringTimeoutReady, setScoringTimeoutReady] = useState<string[]>([]);
  const [rematchStatus, setRematchStatus] = useState<{ acceptedPlayers: string[]; maxPlayers: number } | null>(null);
  const disconnectTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Escuchar eventos del servidor
  React.useEffect(() => {
    let mounted = true;
    let currentSocket: any = null;
    let retryTimer: any = null;

    const handleRoomClosed = ({ roomId: closedRoomId, reason }: { roomId?: string; reason?: string }) => {
      if (reason === 'replaced_by_new_bot_room') return;
      const activeRoomId = localStorage.getItem('casino21_roomId');
      if (closedRoomId && activeRoomId && closedRoomId !== activeRoomId) return;

      localStorage.removeItem('casino21_roomId');
      setGameState(null);
      setMatchAbandonedData(null);
      setStatsData(null);
      setRematchStatus(null);
      setScoringTimeoutReady([]);
      setDisconnectionMessage(null);

      if (reason === 'afk_timeout') {
        setError('Partida contra bot cerrada automáticamente tras 3 turnos sin actividad (AFK).');
      } else if (reason === 'bot_scoring_timeout') {
        setError('La partida contra bot se cerró por espera prolongada entre rondas.');
      } else if (reason === 'bot_turn_recovery_failed') {
        setError('La sala de bot fue cerrada por seguridad ante un estado inesperado.');
      } else if (reason === 'human_disconnected' || reason === 'room_expired') {
        setError('La sala anterior expiró o se cerró por desconexión.');
      }
    };

    const bindSocketEvents = (socket: any) => {
      socket.off('action_error');
      socket.off('timer_update');
      socket.off('player_disconnected');
      socket.off('player_reconnected');
      socket.off('room_joined');
      socket.off('room_created');
      socket.off('game_state_update');
      socket.off('receive_message');
      socket.off('chat_history');
      socket.off('match_abandoned');
      socket.off('stats_updated');
      socket.off('scoring_timeout');
      socket.off('rematch_status');
      socket.off('rematch_started');

      socket.on('action_error', (msg: string) => {
        setError(msg);
      });
      
      socket.on('timer_update', ({ remaining }: { remaining: number }) => {
        setTimeRemaining(remaining);
      });

      socket.on('player_disconnected', ({ message }: { message: string }) => {
        setDisconnectionMessage(message);
        if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
        disconnectTimerRef.current = setTimeout(() => {
          setDisconnectionMessage(null);
        }, 30000);
      });
      socket.on('player_reconnected', () => {
        setDisconnectionMessage(null);
        if (disconnectTimerRef.current) {
          clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = null;
        }
      });

      socket.off('connect');

      socket.on('connect', () => {
        const activeRoomId = localStorage.getItem('casino21_roomId');
        if (activeRoomId) {
          socket.emit('request_game_state', { roomId: activeRoomId });
        }
      });

      socket.on('room_joined', ({ playerId }: { playerId: string }) => {
        setLocalPlayerId(playerId);
        localStorage.setItem('casino21_playerId', playerId);
      });

      socket.on('room_created', ({ playerId }: { playerId: string }) => {
        setLocalPlayerId(playerId);
        localStorage.setItem('casino21_playerId', playerId);
      });

      socket.on('game_state_update', (state: GameState) => {
        setGameState(state);
        const savedPlayerId = localStorage.getItem('casino21_playerId');
        if (savedPlayerId && state.players.some(p => p.id === savedPlayerId)) {
          setLocalPlayerId(savedPlayerId);
        }
        if (state.phase !== 'completed') {
          setStatsData(null);
          setRematchStatus(null);
        }
        // Limpiar el timeout de scoring cuando la fase avanza
        if (state.phase === 'playing' || state.phase === 'completed') {
          setScoringTimeoutReady([]);
        }
      });

      socket.on('receive_message', (msg: ChatMessage) => {
        setChatMessages(prev => [...prev, msg]);
      });

      socket.on('chat_history', (history: ChatMessage[]) => {
        setChatMessages(history || []);
      });

      socket.on('match_abandoned', (data: any) => {
        setMatchAbandonedData(data);
      });

      // Fix #2: Escuchar cuando el servidor confirma que las stats fueron guardadas en DB
      // Esto garantiza que fetchProfile() lea los datos ya actualizados (ELO, coins, XP)
      socket.on('stats_updated', (data: { playerId: string; eloChange: number; coinsEarned: number; xpGained: number; isWinner: boolean }) => {
        setStatsData(data);
        window.dispatchEvent(new CustomEvent('profile_updated'));
        window.dispatchEvent(new CustomEvent('coins_updated'));
        window.dispatchEvent(new CustomEvent('elo_updated'));
      });

      // Temporizador de fase scoring: el servidor avisa si no todos presionaron continuar
      socket.on('scoring_timeout', ({ readyPlayers }: { readyPlayers: string[] }) => {
        setScoringTimeoutReady(readyPlayers);
      });

      socket.on('rematch_status', (status: { acceptedPlayers: string[]; maxPlayers: number }) => {
        setRematchStatus(status);
      });

      socket.on('rematch_started', ({ roomId: newRoomId }: { roomId: string }) => {
        localStorage.setItem('casino21_roomId', newRoomId);
        setRematchStatus(null);
      });

      socket.off('room_closed', handleRoomClosed);
      socket.on('room_closed', handleRoomClosed);
    };

    const setupSocket = async () => {
      try {
        currentSocket = await socketService.connect();
        if (mounted && currentSocket) {
          bindSocketEvents(currentSocket);
        }
      } catch (err) {
        if (mounted) {
          retryTimer = setTimeout(setupSocket, 1500);
        }
      }
    };

    setupSocket();

    return () => {
      mounted = false;
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
      if (currentSocket) {
        currentSocket.off('action_error');
        currentSocket.off('timer_update');
        currentSocket.off('player_disconnected');
        currentSocket.off('player_reconnected');
        currentSocket.off('room_joined');
        currentSocket.off('room_created');
        currentSocket.off('game_state_update');
        currentSocket.off('receive_message');
        currentSocket.off('chat_history');
        currentSocket.off('match_abandoned');
        currentSocket.off('stats_updated');
        currentSocket.off('scoring_timeout');
        currentSocket.off('rematch_status');
        currentSocket.off('rematch_started');
        currentSocket.off('room_closed', handleRoomClosed);
      }
      if (disconnectTimerRef.current) {
        clearTimeout(disconnectTimerRef.current);
        disconnectTimerRef.current = null;
      }
    };
  }, []);

  const playCard = useCallback((action: Action) => {
    setError(null);
    // Ya no mutamos localmente, enviamos al servidor
    // Para simplificar, asumimos que el roomId se puede deducir o guardar globalmente
    // idealmente lo guardamos en el contexto o usamos una lógica de sesión.
    // Aquí mandaremos el evento simple y confiaremos en que el servidor lo asocia por el socket.id
    const socket = socketService.getSocket();
    
    // Como el servidor espera un roomId, por ahora asumiremos que el servidor 
    // lo busca por el socket.id o lo pasamos explícitamente. 
    // Haremos que el cliente no necesite enviar el roomId explícitamente en cada acción
    // si ajustamos el servidor, o lo buscamos en el servidor.
    socket.emit('play_action', action);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const continueToNextRound = useCallback(() => {
    const socket = socketService.getSocket();
    socket.emit('continue_round');
  }, []);

  const sendMessage = useCallback((roomId: string, text: string) => {
    if (!text.trim()) return;
    const socket = socketService.getSocket();
    socket.emit('send_message', { roomId, text });
  }, []);

  const abandonMatch = useCallback((roomId: string) => {
    const socket = socketService.getSocket();
    socket.emit('abandon_match', { roomId });
  }, []);

  const claimRoundVictory = useCallback((roomId: string) => {
    const socket = socketService.getSocket();
    socket.emit('claim_round_victory', { roomId });
  }, []);

  const requestRematch = useCallback((roomId: string) => {
    const socket = socketService.getSocket();
    socket.emit('request_rematch', { roomId });
  }, []);

  return (
    <GameContext.Provider 
      value={{ 
        gameState, 
        setGameState,
        localPlayerId,
        setLocalPlayerId,
        playCard, 
        error, 
        clearError, 
        continueToNextRound,
        timeRemaining,
        disconnectionMessage,
        chatMessages,
        sendMessage,
        abandonMatch,
        matchAbandonedData,
        statsData,
        scoringTimeoutReady,
        claimRoundVictory,
        rematchStatus,
        requestRematch,
      }}
    >
      {children}
    </GameContext.Provider>
  );
}

export function useGame() {
  const context = useContext(GameContext);
  if (context === undefined) {
    throw new Error('useGame must be used within a GameProvider');
  }
  return context;
}
