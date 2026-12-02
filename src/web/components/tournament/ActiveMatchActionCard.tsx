import React, { useEffect, useState } from 'react';
import { Bell, BellOff, BellRing, Clock, Scale, Swords, Wifi, WifiOff } from 'lucide-react';
import { TournamentMatch } from '../TournamentBracket';
import { getRoundDisplayName } from '../../../domain/tournament';
import { TournamentMatchContext } from '../../services/tournamentApi';

const NO_SHOW_TIMEOUT_MS = 180_000;

interface ActiveMatchActionCardProps {
  match: TournamentMatch;
  currentUserId: string;
  matchContext?: TournamentMatchContext | null;
  inviteCooldownEnd?: number;
  isInviting?: boolean;
  isPushSupported?: boolean;
  isPushSubscribed?: boolean;
  isPushLoading?: boolean;
  onSubscribePush?: () => Promise<boolean>;
  onJoinMatch: (match: TournamentMatch) => void;
  onInviteOpponent: (opponentId: string, match: TournamentMatch) => void;
  onClaimWalkover?: (matchId: string) => void;
  onViewPlayer?: (playerId: string) => void;
}

export function ActiveMatchActionCard({
  match,
  currentUserId,
  matchContext,
  inviteCooldownEnd = 0,
  isInviting = false,
  isPushSupported = false,
  isPushSubscribed = true,
  isPushLoading = false,
  onSubscribePush,
  onJoinMatch,
  onInviteOpponent,
  onClaimWalkover,
  onViewPlayer,
}: ActiveMatchActionCardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  const waitingSince = match.waiting_since || matchContext?.waitingSince || null;
  const waitingPlayerId = match.waiting_player_id || matchContext?.waitingPlayerId || null;

  useEffect(() => {
    const needsTick = Boolean(waitingSince) || inviteCooldownEnd > Date.now();
    if (!needsTick) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waitingSince, inviteCooldownEnd]);

  const isPlayer1 = match.player1?.id === currentUserId;
  const localPlayer = isPlayer1 ? match.player1 : match.player2;
  const opponentPlayer = isPlayer1 ? match.player2 : match.player1;
  const opponentId = opponentPlayer?.id || matchContext?.opponent?.id || null;

  const isOpponentWaiting = Boolean(waitingSince && opponentId && waitingPlayerId === opponentId);
  const isMyWaitActive = Boolean(waitingSince && waitingPlayerId === currentUserId);

  const waitElapsedMs = waitingSince ? Math.max(0, nowMs - new Date(waitingSince).getTime()) : 0;
  const waitRemainingSec = waitingSince
    ? Math.max(0, Math.ceil((NO_SHOW_TIMEOUT_MS - waitElapsedMs) / 1000))
    : 0;

  const canClaimWalkoverNow = isMyWaitActive && waitRemainingSec === 0 && Boolean(onClaimWalkover);

  const cooldownSeconds = Math.max(0, Math.ceil((inviteCooldownEnd - nowMs) / 1000));
  const isCooldownActive = cooldownSeconds > 0;

  const canJoin = Boolean(match.player1 && match.player2 && match.game_room_id && match.status !== 'completed');
  const canNotify = Boolean(opponentId && match.game_room_id && match.status !== 'completed');

  const roundLabel = getRoundDisplayName(match.round);
  const seriesLabel =
    (match.best_of ?? 1) > 1 ? ` · Juego ${match.series_game || 1} de ${match.best_of}` : '';

  const formatClock = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border p-4 sm:p-5 transition-all animate-fade-in shadow-xl ${
        isOpponentWaiting
          ? 'border-emerald-400/60 bg-gradient-to-br from-emerald-950/60 via-slate-900/95 to-slate-950 shadow-[0_0_28px_rgba(16,185,129,0.18)]'
          : 'border-casino-gold/50 bg-gradient-to-br from-amber-950/35 via-slate-900/95 to-slate-950 shadow-[0_0_24px_rgba(251,191,36,0.12)]'
      }`}
    >
      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-casino-gold/15 text-casino-gold border border-casino-gold/35">
            ⚡ Tu Cruce Activo
          </span>
          <span className="text-xs font-black text-white uppercase tracking-wider">
            {roundLabel}
            {seriesLabel}
          </span>
        </div>

        {isOpponentWaiting ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
            Tu rival te espera · {formatClock(waitRemainingSec)}
          </span>
        ) : isMyWaitActive ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-400/40 font-mono">
            <Clock className="w-3 h-3" />
            {waitRemainingSec > 0 ? `Esperando rival · ${formatClock(waitRemainingSec)}` : 'Tiempo cumplido'}
          </span>
        ) : opponentPlayer ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-cyan-500/15 text-cyan-300 border border-cyan-400/35">
            Listo para jugar
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/10 text-slate-300 border border-white/15">
            Esperando ganador de llave previa
          </span>
        )}
      </div>

      {/* Cara a cara: Tú vs Rival */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4 rounded-xl bg-black/45 border border-white/10 p-3 sm:p-4 mb-4">
        {/* Jugador Local */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl border border-casino-gold/50 bg-slate-800 flex items-center justify-center overflow-hidden shrink-0 font-black text-casino-gold text-sm">
            {localPlayer?.avatar ? (
              <img src={localPlayer.avatar} alt={localPlayer.name} className="w-full h-full object-cover" />
            ) : (
              (localPlayer?.name || 'T').charAt(0).toUpperCase()
            )}
          </div>
          <div className="min-w-0">
            <span className="text-[9px] font-black uppercase tracking-widest text-casino-gold block">
              Tú
            </span>
            <p className="text-xs sm:text-sm font-black text-white truncate">
              {localPlayer?.name || 'Tú'}
            </p>
          </div>
        </div>

        {/* VS */}
        <div className="flex flex-col items-center justify-center px-2">
          <span className="text-xs sm:text-sm font-black text-slate-400 tracking-widest">VS</span>
          {match.game_room_id && (
            <span className="text-[9px] font-mono text-slate-400 mt-0.5 hidden sm:inline">
              {match.game_room_id}
            </span>
          )}
        </div>

        {/* Rival */}
        <div
          onClick={() => opponentPlayer && onViewPlayer?.(opponentPlayer.id)}
          className={`flex items-center justify-end gap-2.5 min-w-0 text-right ${
            opponentPlayer && onViewPlayer ? 'cursor-pointer group' : ''
          }`}
          title={opponentPlayer && onViewPlayer ? 'Ver perfil del rival' : undefined}
        >
          <div className="min-w-0">
            <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 block">
              Rival
            </span>
            <p className="text-xs sm:text-sm font-black text-white truncate group-hover:text-casino-gold transition-colors">
              {opponentPlayer?.name || 'Por definir'}
            </p>
            {opponentPlayer && matchContext?.opponent && (
              <div className="flex items-center justify-end gap-1.5 mt-1 flex-wrap">
                <span
                  className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-md border ${
                    matchContext.opponent.isOnline
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                      : 'bg-slate-800/80 text-slate-300 border-white/10'
                  }`}
                >
                  {matchContext.opponent.isOnline ? (
                    <Wifi className="w-2.5 h-2.5" />
                  ) : (
                    <WifiOff className="w-2.5 h-2.5" />
                  )}
                  {matchContext.opponent.isOnline ? 'En línea' : 'Desconectado'}
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-md border ${
                    matchContext.opponent.hasPushEnabled
                      ? 'bg-casino-gold/15 text-casino-gold border-casino-gold/30'
                      : 'bg-slate-800/80 text-slate-400 border-white/10'
                  }`}
                  title={
                    matchContext.opponent.hasPushEnabled
                      ? 'Tu rival tiene notificaciones Push activas en su dispositivo'
                      : 'Tu rival recibirá el aviso en el juego y en su bandeja de notificaciones'
                  }
                >
                  {matchContext.opponent.hasPushEnabled ? (
                    <Bell className="w-2.5 h-2.5" />
                  ) : (
                    <BellOff className="w-2.5 h-2.5" />
                  )}
                  {matchContext.opponent.hasPushEnabled ? 'Push activo' : 'Sin Push'}
                </span>
              </div>
            )}
          </div>
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl border border-white/15 bg-slate-800 flex items-center justify-center overflow-hidden shrink-0 font-black text-white text-sm">
            {opponentPlayer ? (
              opponentPlayer.avatar ? (
                <img
                  src={opponentPlayer.avatar}
                  alt={opponentPlayer.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                opponentPlayer.name.charAt(0).toUpperCase()
              )
            ) : (
              <span className="text-slate-400">?</span>
            )}
          </div>
        </div>
      </div>

      {/* Acciones principales */}
      {canJoin ? (
        <div className="flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={() => onJoinMatch(match)}
            className={`flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-lg ${
              isOpponentWaiting
                ? 'bg-emerald-400 hover:bg-emerald-300 text-black'
                : 'bg-emerald-500 hover:bg-emerald-400 text-black'
            }`}
          >
            <Swords className="w-4 h-4" />
            <span>{isOpponentWaiting ? '¡Entrar Ahora! Tu rival espera' : 'Entrar a la Mesa'}</span>
          </button>

          {canNotify && opponentId && (
            <button
              type="button"
              disabled={isInviting || isCooldownActive}
              onClick={() => onInviteOpponent(opponentId, match)}
              className={`sm:w-auto inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black uppercase tracking-wider border transition-all ${
                isInviting || isCooldownActive
                  ? 'bg-slate-800/90 text-slate-300 border-white/10 cursor-not-allowed'
                  : 'bg-casino-gold hover:bg-yellow-400 text-black border-casino-gold shadow-lg'
              }`}
            >
              <BellRing className={`w-4 h-4 ${isInviting ? 'animate-bounce' : ''}`} />
              <span>
                {isInviting
                  ? 'Enviando Push...'
                  : isCooldownActive
                  ? `Reenviar en ${cooldownSeconds}s`
                  : 'Notificar al Rival (Push)'}
              </span>
            </button>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-300 text-center py-1">
          Aún estás esperando que se defina tu rival en la llave anterior. Te avisaremos por notificación Push en cuanto esté listo.
        </p>
      )}

      {/* Botón Walkover cuando se cumple el tiempo */}
      {canClaimWalkoverNow && (
        <button
          type="button"
          onClick={() => onClaimWalkover?.(match.id)}
          className="mt-2.5 w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-black uppercase tracking-wider bg-amber-400 hover:bg-amber-300 text-black transition-colors shadow-md"
        >
          <Scale className="w-4 h-4" />
          <span>Reclamar Victoria por Walkover</span>
        </button>
      )}

      {/* Recordatorio discreto para que el propio jugador active Push */}
      {isPushSupported && !isPushSubscribed && onSubscribePush && (
        <div className="mt-3 pt-3 border-t border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
          <p className="text-[11px] text-slate-300 leading-snug">
            <span className="text-casino-gold font-bold">💡 Consejo:</span> Activa tus notificaciones Push para enterarte al instante cuando tu rival te llame a jugar.
          </p>
          <button
            type="button"
            disabled={isPushLoading}
            onClick={() => void onSubscribePush()}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-casino-gold/15 hover:bg-casino-gold/25 text-casino-gold border border-casino-gold/35 text-[10px] font-black uppercase tracking-wider transition-colors disabled:opacity-50"
          >
            <Bell className="w-3.5 h-3.5" />
            <span>{isPushLoading ? 'Activando...' : 'Activar mis Push'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
