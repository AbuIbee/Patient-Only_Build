-- Post-checkin safety updates must not go stale at checkout.
-- Existing hcn_is_previsit_current() checks notes, medications, contacts,
-- patient info and handoffs. Supplement with exact server-owned digests
-- of allergies, safety/communication fields and active care plans.
CREATE TABLE public.hcn_checkin_review_versions(
  visit_id uuid PRIMARY KEY REFERENCES public.caregiver_visits(id),
  caregiver_id uuid NOT NULL,
  safety_digest text NOT NULL,
  allergy_digest text NOT NULL,
  care_plan_digest text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.hcn_checkin_review_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_checkin_review_versions FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.hcn_checkin_safety_version(p_patient uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_build_object(
    'safety',md5(COALESCE((
      SELECT jsonb_build_object(
        'safety',p.safety_response_instructions,'code',p.code_status,
        'codeSource',p.code_status_source,'communication',p.communication_needs,
        'emergencyName',p.emergency_contact_name,
        'emergencyPhone',p.emergency_contact_phone,
        'preferredHospital',p.preferred_hospital
      )::text
      FROM public.patients p WHERE p.id=p_patient
    ),'null')),
    'allergies',md5(COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id',a.id,'allergen',a.allergen,'severity',a.severity,
        'reaction',a.reaction,'notes',a.notes,'source',a.source
      ) ORDER BY a.id)::text FROM public.patient_allergies a
      WHERE a.patient_id=p_patient
    ),'[]')),
    'care_plan',md5(COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id',c.id,'version',c.version,'goals',c.goals,
        'tasks',c.permitted_tasks,'effective',c.effective_date
      ) ORDER BY c.id)::text FROM public.patient_care_plans c
      WHERE c.patient_id=p_patient AND c.is_current=true
    ),'[]'))
  );
$fn$;
REVOKE ALL ON FUNCTION public.hcn_checkin_safety_version(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.hcn_snapshot_safety_on_checkin_ack()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;versions jsonb;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits WHERE id=NEW.visit_id;
  IF v.id IS NULL OR v.status<>'in_progress' OR v.actual_start IS NULL
     OR NEW.acknowledged_at<v.actual_start THEN
    RETURN NEW;
  END IF;
  versions:=public.hcn_checkin_safety_version(v.patient_id);
  INSERT INTO public.hcn_checkin_review_versions(
    visit_id,caregiver_id,safety_digest,allergy_digest,care_plan_digest,captured_at
  ) VALUES(
    v.id,v.caregiver_id,versions->>'safety',
    versions->>'allergies',versions->>'care_plan',now()
  )
  ON CONFLICT(visit_id) DO UPDATE SET
    caregiver_id=EXCLUDED.caregiver_id,
    safety_digest=EXCLUDED.safety_digest,
    allergy_digest=EXCLUDED.allergy_digest,
    care_plan_digest=EXCLUDED.care_plan_digest,
    captured_at=now();
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER hcn_snapshot_review_versions
AFTER INSERT OR UPDATE OF acknowledged_at ON public.hcn_previsit_acknowledgments
FOR EACH ROW EXECUTE FUNCTION public.hcn_snapshot_safety_on_checkin_ack();
REVOKE ALL ON FUNCTION public.hcn_snapshot_safety_on_checkin_ack() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.hcn_is_checkin_safety_current(p_visit uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS(
    SELECT 1 FROM public.caregiver_visits v
    JOIN public.hcn_checkin_review_versions a
      ON a.visit_id=v.id AND a.caregiver_id=v.caregiver_id
    WHERE v.id=p_visit AND v.actual_start IS NOT NULL AND
      a.captured_at>=v.actual_start AND
      a.safety_digest=(public.hcn_checkin_safety_version(v.patient_id)->>'safety') AND
      a.allergy_digest=(public.hcn_checkin_safety_version(v.patient_id)->>'allergies') AND
      a.care_plan_digest=(public.hcn_checkin_safety_version(v.patient_id)->>'care_plan')
  );
$fn$;
REVOKE ALL ON FUNCTION public.hcn_is_checkin_safety_current(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.hcn_enforce_checkin_review_before_checkout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_exception boolean;
BEGIN
  IF OLD.status='in_progress' AND NEW.status='completed'
    AND EXISTS(SELECT 1 FROM public.covered_patient_memberships c
      WHERE c.organization_id=OLD.organization_id AND c.patient_id=OLD.patient_id)
  THEN
    SELECT EXISTS(
      SELECT 1 FROM public.hcn_checkout_exceptions e WHERE e.visit_id=OLD.id
        AND e.caregiver_id=OLD.caregiver_id AND e.organization_id=OLD.organization_id
        AND e.status IN ('provisional','approved')
    ) INTO v_exception;
    IF NOT v_exception THEN
      IF NOT EXISTS(
        SELECT 1 FROM public.hcn_previsit_acknowledgments a
        WHERE a.visit_id=OLD.id AND a.caregiver_id=OLD.caregiver_id
          AND a.acknowledged_at>=OLD.actual_start
      ) OR NOT public.hcn_is_previsit_current(OLD.id)
        OR NOT public.hcn_is_checkin_safety_current(OLD.id) THEN
        RAISE EXCEPTION 'Review current patient safety, medication and care updates after check-in before checkout'
          USING ERRCODE='22023';
      END IF;
      IF EXISTS(
        SELECT 1 FROM public.hcn_visit_required_tasks t
        WHERE t.visit_id=OLD.id AND t.required=true
          AND NOT EXISTS(SELECT 1 FROM public.hcn_visit_task_receipts r
            WHERE r.visit_task_id=t.id AND r.caregiver_id=OLD.caregiver_id)
      ) THEN
        RAISE EXCEPTION 'Document each required visit task before checkout'
          USING ERRCODE='22023';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;


-- The caregiver-facing status must use the same complete freshness decision
-- as the checkout guard, not report an outdated allergy/plan as "current".
ALTER FUNCTION public.hcn_get_checkin_review(uuid) RENAME TO hcn_get_checkin_review_v1;
REVOKE ALL ON FUNCTION public.hcn_get_checkin_review_v1(uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.hcn_get_checkin_review(p_visit_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_set(
    public.hcn_get_checkin_review_v1(p_visit_id),
    '{current}',
    to_jsonb(
      public.hcn_is_checkin_safety_current(p_visit_id)
      AND public.hcn_is_previsit_current(p_visit_id)
    )
  );
$fn$;
REVOKE ALL ON FUNCTION public.hcn_get_checkin_review(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_get_checkin_review(uuid) TO authenticated;
