import { supabase } from '@/lib/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
const db = supabase as unknown as SupabaseClient;
import { PREVISIT_ATTESTATION, PREVISIT_SECTIONS } from './hcnCareOperationsService';

export type CheckinReview = {
  visitId: string;
  patientId: string;
  lastReviewedAt: string | null;
  current: boolean;
  reviewToken: string;
  changes: { instructions: boolean; safety: boolean; medications: boolean; notes: boolean; handoffs: boolean };
  patient: {
    name: string; safetyInstructions: string | null; codeStatus: string | null; codeStatusSource: string | null;
    communicationNeeds: string | null; emergencyName: string | null;
    emergencyPhone: string | null; preferredHospital: string | null;
    address: string | null;
  };
  information: {
    street: string | null; unit: string | null; city: string | null;
    state: string | null; postalCode: string | null;
    medicalNeeds: string | null; mentalHealthNeeds: string | null;
    physicalNeeds: string | null; updatedAt: string | null;
  } | null;
  allergies: Array<{ allergen: string; reaction: string | null; severity: string | null; notes: string | null; source: string | null }>;
  medications: Array<{ name: string; dosage: string | null; instructions: string | null; updatedAt: string | null }>;
  carePlan: { goals: string; permittedTasks: string | null; version: number; recordedAt: string } | null;
  recentNotes: Array<{ note: string; at: string }>;
  pendingHandoffs: Array<{
    id: string; summary: string; pendingTasks: string | null;
    concerns: string | null; createdAt: string;
  }>;
  healthcareContacts: Array<{
    name: string; role: string; phone: string | null; verification: string | null;
  }>;
};

export type CheckedResult<T> = { data: T | null; error: string | null };

/** Server verifies assigned caregiver, active license and visit status. */
export async function getCheckinReview(visitId: string): Promise<CheckedResult<CheckinReview>> {
  const { data, error } = await db.rpc('hcn_get_checkin_review', { p_visit_id: visitId });
  if (error || !data || typeof data !== 'object')
    return { data: null, error: error?.message ?? 'Patient updates could not be verified; retry while connected.' };
  return { data: data as CheckinReview, error: null };
}

/** Never acknowledge data in the check-in handler itself. The caregiver must see the snapshot first. */
export async function acknowledgeCheckinReview(visitId: string, handoffIds: string[], reviewToken: string): Promise<CheckedResult<string>> {
  const { data, error } = await db.rpc('hcn_acknowledge_checkin_review', {
    p_visit_id: visitId, p_sections: PREVISIT_SECTIONS.map(section => section.id),
    p_handoff_ids: handoffIds, p_attestation: PREVISIT_ATTESTATION,
    p_review_token: reviewToken,
  });
  return { data: error ? null : data as string, error: error?.message ?? null };
}
