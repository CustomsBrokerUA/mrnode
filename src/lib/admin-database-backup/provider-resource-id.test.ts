// @vitest-environment node
import {describe,expect,it} from 'vitest';
import {parseNeonRecoveryResource,isRecoveryProviderResource,distinctRecoveryProviderResources,recoveryResourceMatchesHost} from './provider-resource-id.mjs';
describe('recovery provider resource syntax',()=>{
 const source='neon:synthetic-source:br-source:ep-source:42';
 it('preserves legacy identifiers and recognizes exact Neon coordinates',()=>{
  for(const x of ['dpg-test-a','local/source','fixture_123',source])expect(isRecoveryProviderResource(x)).toBe(true);
  expect(parseNeonRecoveryResource(source)).toEqual({projectId:'synthetic-source',branchId:'br-source',endpointId:'ep-source',databaseId:42});
  expect(recoveryResourceMatchesHost(source,'ep-source.c-9.eu-central-1.aws.neon.tech')).toBe(true);
  expect(recoveryResourceMatchesHost(source,'ep-source.eu-central-1.aws.neon.tech')).toBe(true);
 });
 it('rejects arbitrary colon identifiers, malformed ids, whitespace and shared Neon projects',()=>{
  for(const x of [null,42,'neon:synthetic-source:branch:ep-source:42','neon:synthetic-source:br-source:endpoint:42','neon:synthetic-source:br-source:ep-source:0','neon:synthetic-source:br-source:ep-source:042','neon:synthetic-source:br-source:ep-source:9007199254740992','foo:bar','source\n','x'.repeat(129)])expect(isRecoveryProviderResource(x)).toBe(false);
  expect(distinctRecoveryProviderResources(source,'neon:synthetic-source:br-other:ep-other:43')).toBe(false);
  expect(distinctRecoveryProviderResources(source,'neon:synthetic-target:br-other:ep-other:43')).toBe(true);
  expect(distinctRecoveryProviderResources('dpg-test-a',source)).toBe(true);
  expect(recoveryResourceMatchesHost(source,'ep-source-pooler.c-9.eu-central-1.aws.neon.tech')).toBe(false);
  expect(recoveryResourceMatchesHost(source,'ep-wrong.c-9.eu-central-1.aws.neon.tech')).toBe(false);
 });
});
