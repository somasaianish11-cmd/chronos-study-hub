DROP POLICY IF EXISTS "Authenticated can read rooms" ON public.battle_rooms;
CREATE POLICY "Participants can read rooms" ON public.battle_rooms FOR SELECT TO authenticated
USING (auth.uid() = host_user_id OR auth.uid() = guest_user_id);

DROP POLICY IF EXISTS "Participants can update room" ON public.battle_rooms;
CREATE POLICY "Participants can update room" ON public.battle_rooms FOR UPDATE TO authenticated
USING (auth.uid() = host_user_id OR auth.uid() = guest_user_id)
WITH CHECK (auth.uid() = host_user_id OR auth.uid() = guest_user_id);

CREATE OR REPLACE FUNCTION public.join_battle_room(_code text, _guest_name text)
RETURNS TABLE(id uuid, host_name text, host_user_id uuid, duration_minutes integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.battle_rooms%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO r FROM public.battle_rooms b WHERE b.code = upper(trim(_code)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Room not found'; END IF;
  IF r.host_user_id = auth.uid() THEN RAISE EXCEPTION 'Cannot join own room'; END IF;
  IF r.guest_user_id IS NOT NULL AND r.guest_user_id <> auth.uid() THEN RAISE EXCEPTION 'Room is full'; END IF;
  UPDATE public.battle_rooms SET guest_user_id = auth.uid(),
    guest_name = left(coalesce(nullif(trim(_guest_name), ''), 'Guest'), 40),
    guest_progress = 0, status = 'active', updated_at = now()
  WHERE battle_rooms.id = r.id;
  RETURN QUERY SELECT r.id, r.host_name, r.host_user_id, r.duration_minutes;
END $$;
REVOKE ALL ON FUNCTION public.join_battle_room(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_battle_room(text, text) TO authenticated;