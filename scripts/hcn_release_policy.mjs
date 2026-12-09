// Pure, fail-closed classification for an independently reviewed complete release diff.
export function classifyRelease({complete, files, presentationReviewed = false} = {}) {
  if (complete !== true || !Array.isArray(files) || files.length === 0) return 'critical';
  let risk = 'standard';
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || !['added','modified','removed'].includes(file.status) ||
        file.path.includes('..') || file.path.includes('\\') || file.path.startsWith('/')) return 'critical';
    const p = file.path;
    if (/^(?:public\/marketing\/)[\w./-]+\.(?:png|jpe?g|webp|avif)$/i.test(p)) {
      if (!presentationReviewed) risk = 'controlled';
      continue;
    }
    if (/^(?:src\/pages\/professional\/ProfessionalLandingPage(?:\.test)?\.tsx|src\/pages\/enterprise\/(?:OrganizationDirectorDashboard|DirectorScheduleCalendar)\.tsx|tests\/e2e_hcn_director_safety\.spec\.ts)$/.test(p)) {
      risk = 'controlled'; continue;
    }
    // Unrecognized executable, infrastructure, dependency, schema, or auth changes never receive an exemption.
    return 'critical';
  }
  return risk;
}

const sha = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
export function validateOwnerException(record, candidate, baseline, now = Date.now()) {
  if (!record || !sha(candidate) || !sha(baseline) ||
      record.candidate !== candidate || record.baseline !== baseline ||
      record.owner !== 'AbuIbee' ||
      record.check !== 'optional-cosmetic-visual-review' ||
      record.risk !== 'standard' ||
      !Number.isFinite(Date.parse(record.expiresAt)) ||
      Date.parse(record.expiresAt) <= now || Date.parse(record.expiresAt) > now + 7*86400000 ||
      !/^dpl_[A-Za-z0-9]+$/.test(record.rollbackDeployment ?? '')) return false;
  return ['impact','mitigation','reason'].every(k => typeof record[k] === 'string' && record[k].trim().length >= 15);
}
