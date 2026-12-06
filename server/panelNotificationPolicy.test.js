import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldShowPanelNotificationActions } from '../src/components/panelNotificationPolicy.js';

test('HODs see panel-finalization notices without allocation actions', () => {
  assert.equal(shouldShowPanelNotificationActions('HOD', 'PANEL_FINALIZED'), false);
  assert.equal(shouldShowPanelNotificationActions('HOD', 'ANNOUNCEMENT'), true);
});

test('coordinator panel-finalization notifications retain their actions', () => {
  for (const role of ['PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR', 'PROFESSOR']) {
    assert.equal(shouldShowPanelNotificationActions(role, 'PANEL_FINALIZED'), true);
  }
});
