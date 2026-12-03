import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import type { ProviderPermissionDecision } from '@/shared/types.js';

test('the websocket approves a tool only on an explicit boolean allow', () => {
  const decisions: boolean[] = [];
  const socket = new EventEmitter();
  handleChatConnection(socket as never, { user: { id: 1 } } as never, {
    runtime: {
      resolveToolApproval(_id: string, decision: ProviderPermissionDecision) {
        decisions.push(decision.allow);
      },
    } as never,
  });
  try {
    for (const allow of [false, 'false', undefined, true]) {
      socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'pending', allow }));
    }
    assert.deepEqual(decisions, [false, false, false, true]);
  } finally {
    socket.emit('close');
  }
});
