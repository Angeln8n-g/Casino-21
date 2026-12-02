-- ============================================================
-- TOURNAMENT PUSH & IN-APP NOTIFICATIONS MIGRATION
--
-- Amplía los tipos permitidos en `public.create_notification`
-- para registrar avisos de rival en torneo (`tournament_match_invite`),
-- check-in, walkover, recompensas y avisos sociales sin fallos.
-- Idempotente y 100% retrocompatible con tipos existentes.
-- ============================================================

SET search_path TO public;

CREATE OR REPLACE FUNCTION public.create_notification(
  p_player_id UUID,
  p_type TEXT,
  p_content TEXT,
  p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_allowed_types TEXT[] := ARRAY[
    'friend_request',
    'friend_connected',
    'friend_waiting',
    'game_invitation',
    'tournament_start',
    'tournament_match_invite',
    'tournament_checkin',
    'tournament_walkover',
    'tournament_rewards',
    'round_ready',
    'achievement',
    'level_up',
    'division_change'
  ];
BEGIN
  IF NOT (p_type = ANY(v_allowed_types)) THEN
    RAISE EXCEPTION 'Tipo de notificación inválido: %', p_type;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_player_id) THEN
    RAISE EXCEPTION 'El jugador % no existe', p_player_id;
  END IF;

  INSERT INTO notifications (player_id, type, content, metadata)
  VALUES (p_player_id, p_type, p_content, COALESCE(p_metadata, '{}'::JSONB))
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;
