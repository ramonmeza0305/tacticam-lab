import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const rulesContent = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

test('Dirty Dozen & Eight Pillars static contract checks on firestore.rules', () => {
  assert.match(rulesContent, /rules_version\s*=\s*'2';/);
  assert.match(rulesContent, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesContent, /function isValidId\(id\)/);
  assert.match(rulesContent, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesContent, /function isValidUserProfile\(data, userId\)/);
  assert.match(rulesContent, /function isValidAnalysisSession\(data, userId, sessionId\)/);
  assert.match(rulesContent, /exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);
  assert.match(rulesContent, /allow list:\s*if false;/);
  assert.match(rulesContent, /resource\.data\.ownerId == request\.auth\.uid/);
  assert.match(rulesContent, /incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesContent, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesContent, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesContent, /data\.events\.size\(\) <= 240/);
  assert.match(rulesContent, /data\.heatPoints\.size\(\) <= 800/);
  assert.match(rulesContent, /data\.courtCalibration\.mode in \['auto', 'manual'\]/);
});
