import test from 'node:test';
import assert from 'node:assert/strict';
import { supportsCompatibility,usesOnd060Fixture,compatibilityTestsFor,COMPATIBILITY_TESTS } from './integration/compatibility.cjs';

test('0.4 compatibility fixtures and host tests follow the verified LSP version in either lane', () => {
  for (const version of ['0.1.3','0.3.0','0.3.99']) assert.equal(supportsCompatibility(version), false);
  for (const version of ['0.4.0','0.5.0','0.10.0','1.0.0']) assert.equal(supportsCompatibility(version), true);
  for (const version of ['0.4.0','0.5.0']) assert.equal(usesOnd060Fixture(version), false);
  for (const version of ['0.6.0','0.10.0','1.0.0']) assert.equal(usesOnd060Fixture(version), true);
  assert.deepEqual(compatibilityTestsFor('0.5.0'),COMPATIBILITY_TESTS);
  assert.deepEqual(compatibilityTestsFor('0.6.0'),['ond_060_compatibility','asm_header_uses_ond_completion','completion_qualified_import','definition_qualified_imports','unqualified_internal_import_rejected','unqualified_internal_import_cleared','reserved_interface_identifier_rejected','reserved_interface_identifier_cleared','completion_all_source_files_visible','completion_test_named_source','role_context_completions']);
});
