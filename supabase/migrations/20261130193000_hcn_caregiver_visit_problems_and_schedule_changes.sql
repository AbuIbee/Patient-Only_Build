-- Audited caregiver visit exceptions and schedule change receipts.
-- Scope: active licensed organization and current authorized assignment for writes.
-- Keep all trigger audit rows append-only and RLS restricted.

CREATE TABLE public.hcn_caregiver_visit_problems(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  visit_id uuid NOT NULL REFERENCES public.caregiver_visits(id),
  caregiver_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('running_late','cannot_attend','cannot_complete')),
  reason text NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','acknowledged','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_by uuid,acknowledged_at timestamptz,
  resolved_by uuid,resolved_at timestamptz,resolution_note text
);
CREATE UNIQUE INDEX hcn_one_active_problem_per_kind ON public.hcn_caregiver_visit_problems(visit_id,kind)
WHERE status<>'resolved';
CREATE INDEX hcn_visit_problem_org_time ON public.hcn_caregiver_visit_problems(organization_id,status,created_at DESC);
ALTER TABLE public.hcn_caregiver_visit_problems ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_caregiver_visit_problems FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.hcn_caregiver_visit_problems TO authenticated;
CREATE POLICY hcn_problem_self_or_director_read
ON public.hcn_caregiver_visit_problems FOR SELECT TO authenticated USING (
  (caregiver_id=(SELECT auth.uid())
   AND hcn_private.current_staff_patient_v1(organization_id,patient_id,'caregiver'))
  OR hcn_private.current_director_patient_v1(organization_id,patient_id)
);
CREATE TABLE public.hcn_caregiver_visit_problem_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  problem_id uuid NOT NULL REFERENCES public.hcn_caregiver_visit_problems(id),
  event_type text NOT NULL CHECK(event_type IN ('reported','acknowledged','resolved')),
  actor_id uuid NOT NULL,detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.hcn_caregiver_visit_problem_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_caregiver_visit_problem_events FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.hcn_caregiver_visit_problem_events TO authenticated;
CREATE POLICY hcn_problem_events_scoped ON public.hcn_caregiver_visit_problem_events
FOR SELECT TO authenticated USING(EXISTS(
  SELECT 1 FROM public.hcn_caregiver_visit_problems p WHERE p.id=problem_id
));

CREATE FUNCTION public.hcn_caregiver_report_visit_problem(
  p_visit uuid,p_kind text,p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits; v_problem uuid;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits WHERE id=p_visit AND caregiver_id=auth.uid();
  IF v.id IS NULL OR v.status NOT IN ('scheduled','in_progress')
    OR NOT hcn_private.current_staff_patient_v1(v.organization_id,v.patient_id,'caregiver')
  THEN RAISE EXCEPTION 'Current authorized scheduled/in-progress caregiver visit required' USING ERRCODE='42501';END IF;
  IF p_kind NOT IN ('running_late','cannot_attend','cannot_complete')
    OR char_length(btrim(coalesce(p_reason,''))) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION 'Choose a visit issue and describe it in 10-2000 characters'
      USING ERRCODE='22023';
  END IF;
  IF p_kind='cannot_attend' AND v.status<>'scheduled' THEN
    RAISE EXCEPTION 'Cannot-attend notice must refer to an unstarted visit' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.hcn_caregiver_visit_problems(
    organization_id,patient_id,visit_id,caregiver_id,kind,reason
  ) VALUES(v.organization_id,v.patient_id,v.id,auth.uid(),p_kind,btrim(p_reason))
  ON CONFLICT (visit_id,kind) WHERE status<>'resolved' DO NOTHING
  RETURNING id INTO v_problem;
  IF v_problem IS NOT NULL THEN
    INSERT INTO public.hcn_caregiver_visit_problem_events(problem_id,event_type,actor_id,detail)
    VALUES(v_problem,'reported',auth.uid(),NULL);
  ELSE
    SELECT p.id INTO v_problem FROM public.hcn_caregiver_visit_problems p
    WHERE p.visit_id=v.id AND p.kind=p_kind AND p.status<>'resolved';
  END IF;
  RETURN v_problem;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_caregiver_report_visit_problem(uuid,text,text)
FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_caregiver_report_visit_problem(uuid,text,text) TO authenticated;

CREATE FUNCTION public.hcn_director_action_visit_problem(
  p_problem uuid,p_action text,p_note text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.hcn_caregiver_visit_problems; v_note text:=btrim(coalesce(p_note,''));
BEGIN
  SELECT * INTO v FROM public.hcn_caregiver_visit_problems WHERE id=p_problem FOR UPDATE;
  IF v.id IS NULL OR NOT hcn_private.current_director_patient_v1(v.organization_id,v.patient_id)
  THEN RAISE EXCEPTION 'Director authorization required for visit alert' USING ERRCODE='42501'; END IF;
  IF p_action='acknowledge' AND v.status='open' THEN
    UPDATE public.hcn_caregiver_visit_problems SET status='acknowledged',
      acknowledged_at=now(),acknowledged_by=auth.uid() WHERE id=v.id;
  ELSIF p_action='resolve' AND v.status='acknowledged'
    AND char_length(v_note) BETWEEN 10 AND 2000 THEN
    UPDATE public.hcn_caregiver_visit_problems SET status='resolved',
      resolved_at=now(),resolved_by=auth.uid(),resolution_note=v_note WHERE id=v.id;
  ELSE
    RAISE EXCEPTION 'Invalid visit issue state or missing resolution note' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.hcn_caregiver_visit_problem_events(problem_id,event_type,actor_id,detail)
  VALUES(v.id,CASE WHEN p_action='acknowledge' THEN 'acknowledged' ELSE 'resolved' END,auth.uid(),NULLIF(v_note,''));
  RETURN p_action;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_director_action_visit_problem(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_director_action_visit_problem(uuid,text,text) TO authenticated;

-- Real old/new schedule state. Do NOT classify ordinary start/check-out as
-- a reschedule. Captured atomically by the database, not timestamps inferred
-- from updated_at, which changes on routine visits.
CREATE TABLE public.hcn_caregiver_schedule_changes(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES public.caregiver_visits(id),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  previous_caregiver_id uuid,
  next_caregiver_id uuid,
  previous_start timestamptz,
  previous_end timestamptz,
  next_start timestamptz,
  next_end timestamptz,
  previous_status text NOT NULL,
  next_status text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hcn_schedule_change_org_idx ON public.hcn_caregiver_schedule_changes(organization_id,changed_at DESC);
ALTER TABLE public.hcn_caregiver_schedule_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_caregiver_schedule_changes FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.hcn_caregiver_schedule_changes TO authenticated;
CREATE POLICY hcn_schedule_change_visible_to_affected_active_staff
ON public.hcn_caregiver_schedule_changes FOR SELECT TO authenticated USING (
  EXISTS(
    SELECT 1 FROM public.organization_memberships m
    JOIN public.organization_licenses l ON l.organization_id=m.organization_id
       AND l.status='active' AND l.license_number IS NOT NULL
    WHERE m.organization_id=hcn_caregiver_schedule_changes.organization_id AND m.user_id=auth.uid() AND m.status='active'
      AND (m.user_id=previous_caregiver_id OR m.user_id=next_caregiver_id)
      AND hcn_private.current_staff_patient_v1(hcn_caregiver_schedule_changes.organization_id,hcn_caregiver_schedule_changes.patient_id,'caregiver')
  ) OR hcn_private.current_director_patient_v1(organization_id,patient_id)
);
CREATE TABLE public.hcn_caregiver_schedule_change_receipts(
  change_id uuid NOT NULL REFERENCES public.hcn_caregiver_schedule_changes(id),
  user_id uuid NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(change_id,user_id)
);
ALTER TABLE public.hcn_caregiver_schedule_change_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_caregiver_schedule_change_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.hcn_caregiver_schedule_change_receipts TO authenticated;
CREATE POLICY hcn_schedule_receipt_owner_read
ON public.hcn_caregiver_schedule_change_receipts FOR SELECT TO authenticated
USING(user_id=(SELECT auth.uid()) AND EXISTS(
  SELECT 1 FROM public.hcn_caregiver_schedule_changes c WHERE c.id=change_id
));

CREATE FUNCTION public.hcn_capture_visit_schedule_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF NEW.status IN ('scheduled','canceled','missed')
    AND (
      OLD.caregiver_id IS DISTINCT FROM NEW.caregiver_id OR
      OLD.scheduled_start IS DISTINCT FROM NEW.scheduled_start OR
      OLD.scheduled_end IS DISTINCT FROM NEW.scheduled_end OR
      (OLD.status='scheduled' AND NEW.status IN ('canceled','missed'))
    )
  THEN
    INSERT INTO public.hcn_caregiver_schedule_changes(
      visit_id,organization_id,patient_id,previous_caregiver_id,next_caregiver_id,
      previous_start,previous_end,next_start,next_end,previous_status,next_status
    ) VALUES(NEW.id,NEW.organization_id,NEW.patient_id,OLD.caregiver_id,NEW.caregiver_id,
      OLD.scheduled_start,OLD.scheduled_end,NEW.scheduled_start,NEW.scheduled_end,OLD.status,NEW.status);
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER hcn_capture_visit_schedule_change_trg AFTER UPDATE OF
  caregiver_id,scheduled_start,scheduled_end,status ON public.caregiver_visits
FOR EACH ROW EXECUTE FUNCTION public.hcn_capture_visit_schedule_change();
REVOKE ALL ON FUNCTION public.hcn_capture_visit_schedule_change() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.hcn_caregiver_acknowledge_schedule_change(p_change uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.hcn_caregiver_schedule_changes;
BEGIN
  SELECT * INTO v FROM public.hcn_caregiver_schedule_changes WHERE id=p_change;
  IF v.id IS NULL OR NOT EXISTS(
    SELECT 1 FROM public.organization_memberships m
    JOIN public.organization_licenses l ON l.organization_id=m.organization_id
      AND l.status='active' AND l.license_number IS NOT NULL
    WHERE m.organization_id=v.organization_id AND m.user_id=auth.uid() AND m.status='active'
      AND (m.user_id=v.previous_caregiver_id OR m.user_id=v.next_caregiver_id)
      AND hcn_private.current_staff_patient_v1(v.organization_id,v.patient_id,'caregiver')
  ) THEN RAISE EXCEPTION 'Schedule-change acknowledgment is not authorized' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.hcn_caregiver_schedule_change_receipts(change_id,user_id)
  VALUES(p_change,auth.uid()) ON CONFLICT(change_id,user_id) DO NOTHING;
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_caregiver_acknowledge_schedule_change(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_caregiver_acknowledge_schedule_change(uuid) TO authenticated;
