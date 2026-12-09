import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRelease, validateOwnerException } from './hcn_release_policy.mjs';
const f = path => ({path,status:'modified'});
test('classification is fail closed and never treats arbitrary TSX as cosmetic', () => {
  assert.equal(classifyRelease(), 'critical');
  assert.equal(classifyRelease({complete:false,files:[f('public/marketing/banner.png')],presentationReviewed:true}), 'critical');
  assert.equal(classifyRelease({complete:true,files:[f('public/marketing/banner.png')],presentationReviewed:true}), 'standard');
  assert.equal(classifyRelease({complete:true,files:[f('public/marketing/banner.png')]}), 'controlled');
  assert.equal(classifyRelease({complete:true,files:[f('src/pages/professional/ProfessionalLandingPage.tsx')],presentationReviewed:true}), 'controlled');
  assert.equal(classifyRelease({complete:true,files:[f('public/marketing/banner.png'),f('supabase/migrations/new.sql')],presentationReviewed:true}), 'critical');
  assert.equal(classifyRelease({complete:true,files:[{path:'public/marketing/banner.png',status:'renamed'}],presentationReviewed:true}), 'critical');
  assert.equal(classifyRelease({complete:true,files:[f('.github/workflows/ci.yml')]}), 'critical');
});
test('owner exception is narrow, exact-SHA bound, time limited and rejects mandatory tests', () => {
  const now = Date.parse('2026-12-09T12:00:00Z'), candidate='a'.repeat(40), baseline='b'.repeat(40);
  const e={candidate,baseline,owner:'AbuIbee',check:'optional-cosmetic-visual-review',risk:'standard',expiresAt:'2026-12-10T12:00:00Z',rollbackDeployment:'dpl_Test123',impact:'Decorative image is misaligned.',mitigation:'Restore prior image if needed.',reason:'Owner accepts cosmetic difference.'};
  assert.equal(validateOwnerException(e,candidate,baseline,now),true);
  assert.equal(validateOwnerException({...e,check:'clinical-playwright'},candidate,baseline,now),false);
  assert.equal(validateOwnerException({...e,risk:'controlled'},candidate,baseline,now),false);
  assert.equal(validateOwnerException({...e,expiresAt:'2026-12-08T12:00:00Z'},candidate,baseline,now),false);
  assert.equal(validateOwnerException(e,'c'.repeat(40),baseline,now),false);
  assert.equal(validateOwnerException({...e,owner:'other'},candidate,baseline,now),false);
});
