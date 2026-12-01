-- HCN caregiver check-in first, review immediately afterward.
-- Replaces an older premature "acknowledge everything" step performed BEFORE check-in.
-- Retains active license, patient coverage, caregiver assignment, anti-overlap and
-- 30-minute early check-in server guarantees. No production change until CI passes.
CREATE OR REPLACE FUNCTION public.start_caregiver_visit(
  p_visit_id uuid, p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL
) RETURNS public.caregiver_visits
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_visit public.caregiver_visits;
  v_is_covered boolean;
  v_open public.caregiver_visits;
  v_patient_name text;
  v_checked_in_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_visit FROM public.caregiver_visits
    WHERE id=p_visit_id AND caregiver_id=auth.uid() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Visit does not belong to this caregiver' USING ERRCODE='42501';
  END IF;
  IF v_visit.status NOT IN ('scheduled','missed') THEN
    RAISE EXCEPTION 'Visit cannot start from its current status' USING ERRCODE='22023';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.covered_patient_memberships c
    WHERE c.organization_id=v_visit.organization_id AND c.patient_id=v_visit.patient_id
  ) INTO v_is_covered;
  IF v_is_covered THEN
    -- Authorization is independent of review. Review is required AFTER
    -- successful check-in, and must be completed before ordinary checkout.
    IF NOT hcn_private.current_staff_patient_v1(
      v_visit.organization_id,v_visit.patient_id,'caregiver'
    ) THEN
      RAISE EXCEPTION 'Current licensed caregiver assignment required' USING ERRCODE='42501';
    END IF;
    IF v_visit.scheduled_start IS NULL OR NOT pg_catalog.isfinite(v_visit.scheduled_start) THEN
      RAISE EXCEPTION 'A scheduled start is required to check in' USING ERRCODE='22023';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM public.staff_patient_assignments a
      WHERE a.patient_id=v_visit.patient_id AND a.user_id=auth.uid() AND a.is_active
    ) AND NOT EXISTS (
      SELECT 1 FROM public.caregiver_patients cp
      WHERE cp.patient_id=v_visit.patient_id AND cp.caregiver_id=auth.uid()
    ) THEN
      RAISE EXCEPTION 'Your authorization for this patient has ended' USING ERRCODE='42501';
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('hcn-caregiver-checkin:' || auth.uid()::text, 0)
  );
  SELECT * INTO v_open FROM public.caregiver_visits
    WHERE caregiver_id=auth.uid() AND status='in_progress' AND actual_end IS NULL
    ORDER BY actual_start NULLS LAST, id LIMIT 1;
  IF FOUND THEN
    IF hcn_private.current_staff_patient_v1(
      v_open.organization_id,v_open.patient_id,'caregiver'
    ) OR (
      NOT EXISTS (
        SELECT 1 FROM public.covered_patient_memberships c
        WHERE c.organization_id=v_open.organization_id AND c.patient_id=v_open.patient_id
      ) AND EXISTS (
        SELECT 1 FROM public.caregiver_patients cp
        WHERE cp.patient_id=v_open.patient_id AND cp.caregiver_id=auth.uid()
      )
    ) THEN
      SELECT COALESCE(NULLIF(btrim(p.preferred_name),''),
        NULLIF(btrim(p.first_name || ' ' || p.last_name),''))
      INTO v_patient_name FROM public.patients p WHERE p.id=v_open.patient_id;
    END IF;
    IF v_patient_name IS NOT NULL THEN
      RAISE EXCEPTION 'You are already checked in with %. Check out from % first.',
        v_patient_name,v_patient_name USING ERRCODE='22023';
    END IF;
    RAISE EXCEPTION 'You are already checked in for another visit. Check out from that visit first. If you cannot open it, contact your Director.'
      USING ERRCODE='22023';
  END IF;
  v_checked_in_at := pg_catalog.clock_timestamp();
  IF v_is_covered AND v_checked_in_at < v_visit.scheduled_start - interval '30 minutes' THEN
    RAISE EXCEPTION 'Check-in opens 30 minutes before the scheduled start' USING ERRCODE='22023';
  END IF;
  UPDATE public.caregiver_visits
  SET status='in_progress',actual_start=v_checked_in_at,
    evv_latitude=p_latitude,evv_longitude=p_longitude,updated_at=v_checked_in_at
  WHERE id=p_visit_id RETURNING * INTO v_visit;
  RETURN v_visit;
END;
$fn$;
REVOKE ALL ON FUNCTION public.start_caregiver_visit(uuid,double precision,double precision) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.start_caregiver_visit(uuid,double precision,double precision) TO authenticated;

-- A post-check-in receipt snapshots authoritative change-watermarks, NEVER
-- client-supplied versions or a claim that data was reviewed before it appeared.
CREATE OR REPLACE FUNCTION public.hcn_acknowledge_checkin_review(
  p_visit_id uuid,p_sections text[],p_handoff_ids uuid[],p_attestation text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_visit public.caregiver_visits;
  v_handoff timestamptz;
  v_note timestamptz;
  v_meds timestamptz;
  v_contacts timestamptz;
  v_info timestamptz;
  v_receipt uuid;
  v_id uuid;
BEGIN
  SELECT * INTO v_visit FROM public.caregiver_visits
    WHERE id=p_visit_id AND caregiver_id=auth.uid() FOR UPDATE;
  IF NOT FOUND OR v_visit.status<>'in_progress' OR v_visit.actual_start IS NULL
     OR NOT hcn_private.current_staff_patient_v1(v_visit.organization_id,v_visit.patient_id,'caregiver')
  THEN RAISE EXCEPTION 'Active checked-in caregiver authorization required'
    USING ERRCODE='42501'; END IF;
  IF p_attestation IS DISTINCT FROM
    'I reviewed the available records and understand that this acknowledgment does not authorize clinical decisions.'
    OR p_sections IS NULL OR
    NOT p_sections @> ARRAY['patient_updates','care_plan','medications','healthcare_contacts','handoffs']::text[]
    OR cardinality(p_sections)>12 THEN
    RAISE EXCEPTION 'Every applicable update group must be reviewed after check-in' USING ERRCODE='22023';
  END IF;

  -- Check-in update review is also the receiver acknowledgment for only
  -- the selected handoffs; do not silently acknowledge a handoff not shown.
  IF EXISTS(
    SELECT 1 FROM public.shift_handoffs h
    WHERE h.organization_id=v_visit.organization_id AND h.patient_id=v_visit.patient_id
      AND h.author_id IS DISTINCT FROM auth.uid()
      AND h.created_at >= v_visit.actual_start-interval '48 hours'
      AND h.created_at <= now()
      AND NOT EXISTS (
        SELECT 1 FROM public.shift_handoff_acknowledgments a
        WHERE a.handoff_id=h.id AND a.acknowledged_by=auth.uid()
      )
      AND NOT (h.id=ANY(COALESCE(p_handoff_ids,ARRAY[]::uuid[])))
  ) THEN
    RAISE EXCEPTION 'Review and select all pending patient handoffs' USING ERRCODE='22023';
  END IF;
  IF EXISTS(
    SELECT 1 FROM unnest(COALESCE(p_handoff_ids,ARRAY[]::uuid[])) id
    WHERE NOT EXISTS(
      SELECT 1 FROM public.shift_handoffs h
      WHERE h.id=id AND h.organization_id=v_visit.organization_id
        AND h.patient_id=v_visit.patient_id
        AND h.author_id IS DISTINCT FROM auth.uid()
        AND h.created_at>=v_visit.actual_start-interval '48 hours'
    )
  ) THEN
    RAISE EXCEPTION 'A handoff receipt is not authorized for this checked-in patient'
      USING ERRCODE='42501';
  END IF;
  INSERT INTO public.shift_handoff_acknowledgments(handoff_id,acknowledged_by)
  SELECT DISTINCT id,auth.uid() FROM unnest(COALESCE(p_handoff_ids,ARRAY[]::uuid[])) id
  ON CONFLICT(handoff_id,acknowledged_by) DO NOTHING;
  SELECT max(created_at) INTO v_handoff FROM public.shift_handoffs
    WHERE organization_id=v_visit.organization_id AND patient_id=v_visit.patient_id;
  SELECT max(updated_at) INTO v_note FROM public.patient_notes
    WHERE patient_id=v_visit.patient_id AND note_type NOT IN
      ('therapist_session','clinical_observation','care_partner_personal');
  SELECT max(updated_at) INTO v_meds FROM public.medications
    WHERE patient_id=v_visit.patient_id;
  SELECT max(updated_at) INTO v_contacts FROM public.patient_care_providers
    WHERE patient_id=v_visit.patient_id;
  SELECT max(updated_at) INTO v_info FROM public.hcn_patient_information
    WHERE patient_id=v_visit.patient_id AND organization_id=v_visit.organization_id;
  INSERT INTO public.hcn_previsit_acknowledgments(
    visit_id,organization_id,patient_id,caregiver_id,reviewed_sections,
    latest_handoff_at,latest_patient_note_at,latest_medications_at,
    latest_contacts_at,latest_patient_information_at,attestation
  ) VALUES(
    p_visit_id,v_visit.organization_id,v_visit.patient_id,auth.uid(),p_sections,
    v_handoff,v_note,v_meds,v_contacts,v_info,p_attestation
  )
  ON CONFLICT (visit_id,caregiver_id) DO UPDATE SET
    reviewed_sections=EXCLUDED.reviewed_sections,
    latest_handoff_at=EXCLUDED.latest_handoff_at,
    latest_patient_note_at=EXCLUDED.latest_patient_note_at,
    latest_medications_at=EXCLUDED.latest_medications_at,
    latest_contacts_at=EXCLUDED.latest_contacts_at,
    latest_patient_information_at=EXCLUDED.latest_patient_information_at,
    attestation=EXCLUDED.attestation,
    acknowledged_at=now()
  RETURNING id INTO v_receipt;
  -- The previously shared receipt function has a 24-hour freshness window
  -- and watermark checks, so any subsequent changed record invalidates it.
  RETURN v_receipt;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_acknowledge_checkin_review(uuid,text[],uuid[],text)
  FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_acknowledge_checkin_review(uuid,text[],uuid[],text)
  TO authenticated;

-- Deny ordinary checkout until caregiver has reviewed updates after their
-- actual check-in. Enforcement is server-side, including direct RPC calls.
CREATE FUNCTION public.hcn_enforce_checkin_review_before_checkout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF OLD.status='in_progress' AND NEW.status='completed'
    AND EXISTS (SELECT 1 FROM public.covered_patient_memberships c
      WHERE c.organization_id=OLD.organization_id AND c.patient_id=OLD.patient_id)
  THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.hcn_previsit_acknowledgments a
      WHERE a.visit_id=OLD.id AND a.caregiver_id=OLD.caregiver_id
        AND a.acknowledged_at>=OLD.actual_start
    ) OR NOT public.hcn_is_previsit_current(OLD.id) THEN
      RAISE EXCEPTION 'Review and acknowledge current patient updates after check-in before checkout'
        USING ERRCODE='22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER hcn_checkin_review_checkout_guard
BEFORE UPDATE OF status ON public.caregiver_visits
FOR EACH ROW EXECUTE FUNCTION public.hcn_enforce_checkin_review_before_checkout();
REVOKE ALL ON FUNCTION public.hcn_enforce_checkin_review_before_checkout()
  FROM PUBLIC,anon,authenticated;

COMMENT ON FUNCTION public.hcn_acknowledge_checkin_review(uuid,text[],uuid[],text) IS
  'Called only after successful check-in, after the caregiver sees patient, safety, medication and handoff changes. Record server-owned review watermarks.';
