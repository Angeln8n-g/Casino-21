import React, { useEffect, useState, useCallback } from 'react';
import { BellOff, BellRing, Clock, LogOut, Scale, Trophy, Wifi, WifiOff } from 'lucide-react';
import { AudioControlButton } from '../AudioControlButton';
import {
  claimTournamentWalkoverApi,
  formatInviteDeliveryMessage,
  getTournamentMatchContextApi,
  inviteTournamentOpponentApi,
  TournamentMatchContext,
} from '../../services/tournamentApi';

const DEFAULT_TIMEOUT_SEC = 180;

interface TournamentWaitingRoomCardProps {
  roomId: string;
  playerName: string;
  playerAvatar?: string | null;
  playersInRoomData: Array<{ name: string; id?: string; avatar?: string | null }>;
  countdown: number | null;
  onCancelRoom: () => void;
}

export function TournamentWaitingRoomCard({
  roomId,
  playerName,
  playerAvatar,
  playersInRoomData,
  countdown,
  onCancelRoom,
}: TournamentWaitingRoomCardProps) {
  const [context, setContext] = useState<TournamentMatchContext | null>(null);
  const [loadingContext, setLoadingContext] = useState(true);
  const [sendingPush, setSendingPush] = useState(false);
  const [claimingWalkover, setClaimingWalkover] = useState(false);
  const [cooldownEnd, setCooldownEnd] = useState(0);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [enteredAtMs] = useState(() => Date.now());

  const fetchContext = useCallback(async () => {
    const res = await getTournamentMatchContextApi({ roomId });
    if (res.success && res.match) {
      setContext(res.match);
      if (res.match.inviteCooldownSeconds > 0) {
        setCooldownEnd((prev) =>
          Math.max(prev, Date.now() + res.match!.inviteCooldownSeconds * 1000)
        );
      }
    }
    setLoadingContext(false);
  }, [roomId]);

  useEffect(() => {
    fetchContext();
    const poll = window.setInterval(fetchContext, 10_000);
    return () => window.clearInterval(poll);
  }, [fetchContext]);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const showNotice = (type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    window.setTimeout(() => setFeedback(null), 6000);
  };

  const handleNotifyRival = async () => {
    if (sendingPush || cooldownEnd > Date.now()) return;
    setSendingPush(true);
    try {
      const res = await inviteTournamentOpponentApi({
        matchId: context?.matchId,
        opponentId: context?.opponent?.id,
        roomId,
        eventTitle: context?.eventTitle,
        senderName: playerName,
      });

      if (res.success) {
        setCooldownEnd(Date.now() + (res.retryAfterSeconds ?? 60) * 1000);
        showNotice('ok', formatInviteDeliveryMessage(res));
        fetchContext();
      } else {
        if (res.retryAfterSeconds && res.retryAfterSeconds > 0) {
          setCooldownEnd(Date.now() + res.retryAfterSeconds * 1000);
        }
        showNotice('err', res.error || 'No se pudo enviar el aviso push.');
      }
    } finally {
      setSendingPush(false);
    }
  };

  const handleClaimWalkover = async () => {
    if (!context?.matchId || claimingWalkover) return;
    setClaimingWalkover(true);
    try {
      const res = await claimTournamentWalkoverApi(context.matchId);
      if (res.success) {
        showNotice('ok', '🏆 ¡Victoria por Walkover confirmada! Avanzaste a la siguiente ronda.');
        window.setTimeout(() => onCancelRoom(), 1500);
      } else {
        showNotice('err', res.error || 'Aún no se cumple el tiempo reglamentario.');
      }
    } finally {
      setClaimingWalkover(false);
    }
  };

  const timeoutMs = (context?.timeoutSeconds || DEFAULT_TIMEOUT_SEC) * 1000;
  const waitStartMs = context?.waitingSince
    ? new Date(context.waitingSince).getTime()
    : enteredAtMs;
  const waitElapsedMs = Math.max(0, nowMs - waitStartMs);
  const waitRemainingSec = Math.max(0, Math.ceil((timeoutMs - waitElapsedMs) / 1000));
  const waitMinutes = Math.floor(waitRemainingSec / 60);
  const waitSeconds = waitRemainingSec % 60;

  const cooldownSec = Math.max(0, Math.ceil((cooldownEnd - nowMs) / 1000));
  const bothPresent = playersInRoomData.length >= 2;

  return (
    <div className="flex items-center justify-center min-h-screen p-4 md:p-6 relative z-10">
      <div className="glass-panel-strong p-5 md:p-8 max-w-md w-full text-center animate-fade-in border border-casino-gold/35 shadow-[0_0_40px_rgba(251,191,36,0.12)]">
        <div className="flex items-center justify-between mb-4">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-casino-gold/15 text-casino-gold border border-casino-gold/35">
            <Trophy className="w-3 h-3" />
            Mesa de Torneo
          </span>
          <AudioControlButton compact />
        </div>

        {/* Título del torneo y ronda */}
        <div className="mb-5">
          <h2 className="text-xl sm:text-2xl font-display font-black text-white leading-tight">
            {context?.eventTitle || 'Partida Oficial de Torneo'}
          </h2>
          <p className="text-xs font-bold text-casino-gold uppercase tracking-widest mt-1">
            {context
              ? `${context.roundName}${context.bestOf > 1 ? ` · Juego ${context.seriesGame}/${context.bestOf}` : ''}`
              : 'Preparando cruce...'}
            <span className="text-slate-400 font-mono ml-2">#{roomId}</span>
          </p>
        </div>

        {/* Jugadores 1v1 */}
        <div className="space-y-2.5 mb-5 text-left">
          {/* Tú */}
          <div className="bg-emerald-500/10 border border-emerald-400/35 py-2.5 px-3.5 rounded-xl flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-full border-2 border-emerald-400 overflow-hidden bg-slate-800 flex items-center justify-center shrink-0 text-sm font-black text-emerald-200">
                {playerAvatar ? (
                  <img src={playerAvatar} alt={playerName} className="w-full h-full object-cover" />
                ) : (
                  playerName.charAt(0).toUpperCase()
                )}
              </div>
              <div className="min-w-0">
                <span className="text-[9px] font-black uppercase tracking-widest text-emerald-300 block">
                  En mesa (Tú)
                </span>
                <p className="text-sm font-bold text-white truncate">{playerName}</p>
              </div>
            </div>
            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/35 shrink-0">
              ✓ Listo
            </span>
          </div>

          {/* Rival */}
          <div
            className={`py-2.5 px-3.5 rounded-xl flex items-center justify-between gap-3 border ${
              bothPresent
                ? 'bg-emerald-500/10 border-emerald-400/35'
                : 'bg-slate-950/60 border-dashed border-white/15'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-full border-2 border-white/15 overflow-hidden bg-slate-800 flex items-center justify-center shrink-0 text-sm font-black text-white">
                {context?.opponent?.avatar ? (
                  <img
                    src={context.opponent.avatar}
                    alt={context.opponent.username}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  (context?.opponent?.username || '?').charAt(0).toUpperCase()
                )}
              </div>
              <div className="min-w-0">
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 block">
                  Tu Rival
                </span>
                <p className="text-sm font-bold text-white truncate">
                  {context?.opponent?.username || (loadingContext ? 'Cargando...' : 'Esperando rival...')}
                </p>
                {context?.opponent && !bothPresent && (
                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                        context.opponent.isOnline
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                          : 'bg-slate-800 text-slate-300 border-white/10'
                      }`}
                    >
                      {context.opponent.isOnline ? (
                        <Wifi className="w-2.5 h-2.5" />
                      ) : (
                        <WifiOff className="w-2.5 h-2.5" />
                      )}
                      {context.opponent.isOnline ? 'En línea' : 'Desconectado'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                        context.opponent.hasPushEnabled
                          ? 'bg-casino-gold/15 text-casino-gold border-casino-gold/30'
                          : 'bg-slate-800 text-slate-400 border-white/10'
                      }`}
                    >
                      {context.opponent.hasPushEnabled ? (
                        <BellRing className="w-2.5 h-2.5" />
                      ) : (
                        <BellOff className="w-2.5 h-2.5" />
                      )}
                      {context.opponent.hasPushEnabled ? 'Push activo' : 'Sin Push'}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <span
              className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full shrink-0 border ${
                bothPresent
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/35'
                  : 'bg-amber-500/15 text-amber-300 border-amber-400/30'
              }`}
            >
              {bothPresent ? '✓ Listo' : 'Esperando'}
            </span>
          </div>
        </div>

        {/* Estado central: Countdown de inicio o Espera No-Show */}
        {countdown !== null ? (
          <div className="flex flex-col items-center gap-2 py-3 mb-4">
            <div className="text-4xl font-black text-yellow-400 drop-shadow-[0_0_15px_rgba(250,204,21,0.8)] animate-pulse">
              {countdown > 0 ? countdown : '¡YA!'}
            </div>
            <span className="text-xs font-black text-yellow-200 uppercase tracking-widest">
              ¡Rival conectado! Iniciando Partida...
            </span>
          </div>
        ) : (
          <div className="rounded-2xl bg-black/45 border border-white/10 p-4 mb-5 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300 font-bold inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-300" />
                Tolerancia Walkover
              </span>
              <span className="font-mono font-black text-base text-amber-300">
                {waitRemainingSec > 0
                  ? `${waitMinutes}:${String(waitSeconds).padStart(2, '0')}`
                  : '0:00'}
              </span>
            </div>

            <p className="text-[11px] text-slate-300 leading-relaxed text-left">
              Ya enviamos una notificación automática a tu rival al entrar a la mesa. Puedes volver a notificarle por Push o reclamar Walkover si no llega en 3 minutos.
            </p>

            {/* Botón Push al Rival */}
            <button
              type="button"
              disabled={sendingPush || cooldownSec > 0}
              onClick={handleNotifyRival}
              className={`w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black uppercase tracking-wider border transition-all ${
                sendingPush || cooldownSec > 0
                  ? 'bg-slate-800/90 text-slate-300 border-white/10 cursor-not-allowed'
                  : 'bg-casino-gold hover:bg-yellow-400 text-black border-casino-gold shadow-lg'
              }`}
            >
              <BellRing className={`w-4 h-4 ${sendingPush ? 'animate-bounce' : ''}`} />
              <span>
                {sendingPush
                  ? 'Enviando Push...'
                  : cooldownSec > 0
                  ? `Reenviar Push en ${cooldownSec}s`
                  : 'Notificar al Rival (Push)'}
              </span>
            </button>

            {/* Reclamar Walkover cuando se cumple el tiempo */}
            {waitRemainingSec === 0 && context?.matchId && (
              <button
                type="button"
                disabled={claimingWalkover}
                onClick={handleClaimWalkover}
                className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black uppercase tracking-wider bg-amber-400 hover:bg-amber-300 text-black transition-colors shadow-lg disabled:opacity-50"
              >
                <Scale className="w-4 h-4" />
                <span>
                  {claimingWalkover ? 'Procesando Walkover...' : 'Reclamar Victoria por Walkover'}
                </span>
              </button>
            )}
          </div>
        )}

        {feedback && (
          <div
            className={`mb-4 px-3.5 py-2.5 rounded-xl border text-xs font-bold text-left ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Salir de la espera */}
        {!bothPresent && countdown === null && (
          <button
            type="button"
            onClick={onCancelRoom}
            className="w-full inline-flex items-center justify-center gap-2 px-6 py-2.5 bg-red-500/10 hover:bg-red-500/20 text-red-300 hover:text-red-200 border border-red-500/30 hover:border-red-500/50 rounded-xl font-bold text-xs uppercase tracking-wider transition-all"
          >
            <LogOut className="w-4 h-4" />
            <span>Salir de la Mesa</span>
          </button>
        )}
      </div>
    </div>
  );
}
