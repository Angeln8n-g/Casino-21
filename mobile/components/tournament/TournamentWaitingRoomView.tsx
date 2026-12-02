import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, Pressable, ActivityIndicator, Alert } from 'react-native';
import { BellRing, BellOff, Clock, LogOut, Trophy, Wifi, WifiOff } from 'lucide-react-native';
import {
  claimTournamentWalkoverApi,
  formatInviteDeliveryMessage,
  getTournamentMatchContextApi,
  inviteTournamentOpponentApi,
  TournamentMatchContext,
} from '../../services/tournamentApi';
import { triggerHaptic } from '../../utils/haptics';

const DEFAULT_TIMEOUT_SEC = 180;

interface TournamentWaitingRoomViewProps {
  roomId: string;
  playerName: string;
  onLeave: () => void;
}

export function TournamentWaitingRoomView({
  roomId,
  playerName,
  onLeave,
}: TournamentWaitingRoomViewProps) {
  const [context, setContext] = useState<TournamentMatchContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [sendingPush, setSendingPush] = useState(false);
  const [claimingWalkover, setClaimingWalkover] = useState(false);
  const [cooldownEnd, setCooldownEnd] = useState(0);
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
    setLoading(false);
  }, [roomId]);

  useEffect(() => {
    fetchContext();
    const poll = setInterval(fetchContext, 10000);
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [fetchContext]);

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
        triggerHaptic('success');
        setCooldownEnd(Date.now() + (res.retryAfterSeconds ?? 60) * 1000);
        Alert.alert('🔔 Notificación enviada', formatInviteDeliveryMessage(res));
        fetchContext();
      } else {
        if (res.retryAfterSeconds && res.retryAfterSeconds > 0) {
          setCooldownEnd(Date.now() + res.retryAfterSeconds * 1000);
        }
        Alert.alert('No se pudo avisar', res.error || 'No se pudo enviar el aviso push.');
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
        triggerHaptic('success');
        Alert.alert('🏆 ¡Victoria por Walkover!', 'Avanzaste reglamentariamente a la siguiente ronda.');
        onLeave();
      } else {
        Alert.alert('Walkover no disponible', res.error || 'Aún no se cumple el tiempo reglamentario.');
      }
    } finally {
      setClaimingWalkover(false);
    }
  };

  const timeoutMs = (context?.timeoutSeconds || DEFAULT_TIMEOUT_SEC) * 1000;
  const waitStartMs = context?.waitingSince
    ? new Date(context.waitingSince).getTime()
    : enteredAtMs;
  const waitRemainingSec = Math.max(0, Math.ceil((timeoutMs - Math.max(0, nowMs - waitStartMs)) / 1000));
  const waitMin = Math.floor(waitRemainingSec / 60);
  const waitSec = waitRemainingSec % 60;
  const cooldownSec = Math.max(0, Math.ceil((cooldownEnd - nowMs) / 1000));

  return (
    <View className="flex-1 bg-slate-950 justify-center items-center px-5">
      <View className="w-full max-w-sm bg-slate-900 border border-amber-500/40 rounded-3xl p-6">
        <View className="flex-row items-center justify-center gap-2 mb-3">
          <View className="bg-amber-500/15 border border-amber-500/35 px-3 py-1 rounded-full flex-row items-center gap-1.5">
            <Trophy color="#fbbf24" size={14} />
            <Text className="text-amber-400 text-[10px] font-black uppercase tracking-widest">
              Mesa de Torneo
            </Text>
          </View>
        </View>

        <Text className="text-white font-black text-xl text-center">
          {context?.eventTitle || 'Partida de Torneo'}
        </Text>
        <Text className="text-amber-400 font-bold text-xs text-center uppercase tracking-wider mt-1 mb-5">
          {context ? context.roundName : 'Preparando cruce...'} • #{roomId}
        </Text>

        {/* Estado Jugadores */}
        <View className="bg-slate-950 rounded-2xl border border-slate-800 p-3.5 mb-4 gap-2.5">
          <View className="flex-row items-center justify-between">
            <View className="flex-1 mr-2">
              <Text className="text-emerald-400 text-[9px] font-black uppercase">En Mesa (Tú)</Text>
              <Text className="text-white font-bold text-sm" numberOfLines={1}>
                {playerName}
              </Text>
            </View>
            <View className="bg-emerald-500/20 border border-emerald-400/40 px-2.5 py-0.5 rounded-full">
              <Text className="text-emerald-300 font-black text-[10px]">✓ LISTO</Text>
            </View>
          </View>

          <View className="h-px bg-slate-800" />

          <View className="flex-row items-center justify-between">
            <View className="flex-1 mr-2">
              <Text className="text-slate-400 text-[9px] font-black uppercase">Tu Rival</Text>
              <Text className="text-white font-bold text-sm" numberOfLines={1}>
                {context?.opponent?.username || (loading ? 'Cargando...' : 'Esperando rival...')}
              </Text>
              {context?.opponent && (
                <View className="flex-row items-center gap-1.5 mt-1">
                  <View className="flex-row items-center gap-1">
                    {context.opponent.isOnline ? (
                      <Wifi color="#34d399" size={11} />
                    ) : (
                      <WifiOff color="#94a3b8" size={11} />
                    )}
                    <Text className={`text-[10px] font-bold ${context.opponent.isOnline ? 'text-emerald-300' : 'text-slate-400'}`}>
                      {context.opponent.isOnline ? 'En línea' : 'Desconectado'}
                    </Text>
                  </View>
                  <Text className="text-slate-600">•</Text>
                  <View className="flex-row items-center gap-1">
                    {context.opponent.hasPushEnabled ? (
                      <BellRing color="#fbbf24" size={11} />
                    ) : (
                      <BellOff color="#94a3b8" size={11} />
                    )}
                    <Text className={`text-[10px] font-bold ${context.opponent.hasPushEnabled ? 'text-amber-300' : 'text-slate-400'}`}>
                      {context.opponent.hasPushEnabled ? 'Push activo' : 'Sin Push'}
                    </Text>
                  </View>
                </View>
              )}
            </View>
            <ActivityIndicator size="small" color="#fbbf24" />
          </View>
        </View>

        {/* Temporizador Walkover */}
        <View className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3.5 mb-4">
          <View className="flex-row items-center justify-between mb-1.5">
            <View className="flex-row items-center gap-1.5">
              <Clock color="#fbbf24" size={14} />
              <Text className="text-amber-300 text-xs font-bold">Tolerancia Walkover</Text>
            </View>
            <Text className="text-amber-300 font-mono font-black text-base">
              {waitRemainingSec > 0 ? `${waitMin}:${String(waitSec).padStart(2, '0')}` : '0:00'}
            </Text>
          </View>
          <Text className="text-slate-300 text-[11px] leading-relaxed">
            Ya notificamos a tu rival al entrar a la mesa. Puedes volver a enviarle una notificación Push si aún no entra.
          </Text>
        </View>

        {/* Botón Push al Rival */}
        <Pressable
          disabled={sendingPush || cooldownSec > 0}
          onPress={handleNotifyRival}
          className={`py-3 rounded-2xl items-center flex-row justify-center gap-2 border mb-2.5 ${
            sendingPush || cooldownSec > 0
              ? 'bg-slate-800 border-slate-700'
              : 'bg-amber-500 active:bg-amber-600 border-amber-400'
          }`}
        >
          <BellRing color={sendingPush || cooldownSec > 0 ? '#94a3b8' : '#020617'} size={16} />
          <Text
            className={`font-black text-xs uppercase tracking-wider ${
              sendingPush || cooldownSec > 0 ? 'text-slate-400' : 'text-slate-950'
            }`}
          >
            {sendingPush
              ? 'Enviando Push...'
              : cooldownSec > 0
              ? `Reenviar Push en ${cooldownSec}s`
              : 'Notificar al Rival (Push)'}
          </Text>
        </Pressable>

        {waitRemainingSec === 0 && context?.matchId && (
          <Pressable
            disabled={claimingWalkover}
            onPress={handleClaimWalkover}
            className="py-3 rounded-2xl items-center justify-center bg-emerald-500 active:bg-emerald-600 mb-2.5"
          >
            <Text className="text-slate-950 font-black text-xs uppercase tracking-wider">
              {claimingWalkover ? 'Procesando...' : '⚖️ Reclamar Victoria por Walkover'}
            </Text>
          </Pressable>
        )}

        <Pressable
          onPress={onLeave}
          className="py-3 rounded-2xl items-center flex-row justify-center gap-2 bg-red-500/15 border border-red-500/35 active:bg-red-500/25"
        >
          <LogOut color="#f87171" size={16} />
          <Text className="text-red-300 font-bold text-xs uppercase tracking-wider">
            Salir de la Mesa
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
