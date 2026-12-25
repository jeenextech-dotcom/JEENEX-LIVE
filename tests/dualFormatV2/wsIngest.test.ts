import assert from 'node:assert/strict';
import test from 'node:test';

import {canTransitionSessionState} from '../../backend/src/services/live/dualFormatV2/lifecycle.ts';
import {WEBM_EBML_HEADER_MAGIC} from './fixtures.ts';
import {
  createContainerSafeIngestGuard,
  createMockTicketAuthority,
  createMockUpgradeRouter,
} from './mocks.ts';

test('Signed WebSocket ingest ticket verifies once and rejects replay, expiry, tampering, and wrong owner', () => {
  const auth = createMockTicketAuthority();

  // Valid single-use ticket
  const issued = auth.issueTicket({sessionId: 'sess_1', userId: 'user_A', ttlMs: 60_000});
  assert.deepEqual(
    auth.verifyAndConsume({sessionId: 'sess_1', ticket: issued.ticket, expectedUserId: 'user_A'}),
    {ok: true, userId: 'user_A'}
  );

  // Replay rejected
  const replay = auth.verifyAndConsume({
    sessionId: 'sess_1',
    ticket: issued.ticket,
    expectedUserId: 'user_A',
  });
  assert.equal(replay.ok, false);

  // Wrong owner rejected (and does not consume valid owner's ticket)
  const owned = auth.issueTicket({sessionId: 'sess_2', userId: 'user_A', ttlMs: 60_000});
  const wrongOwner = auth.verifyAndConsume({
    sessionId: 'sess_2',
    ticket: owned.ticket,
    expectedUserId: 'user_B',
  });
  assert.equal(wrongOwner.ok, false);

  // Tampered signature rejected
  const tampered = `${owned.ticket.slice(0, -2)}XX`;
  const badSig = auth.verifyAndConsume({
    sessionId: 'sess_2',
    ticket: tampered,
    expectedUserId: 'user_A',
  });
  assert.equal(badSig.ok, false);

  // Expired ticket rejected
  const expired = auth.issueTicket({sessionId: 'sess_3', userId: 'user_A', ttlMs: -1000});
  const expRes = auth.verifyAndConsume({
    sessionId: 'sess_3',
    ticket: expired.ticket,
    expectedUserId: 'user_A',
  });
  assert.equal(expRes.ok, false);
});

test('Ingest guard enforces EBML header first, monotonic sequences, and rejects duplicate header on reconnect', () => {
  const guard = createContainerSafeIngestGuard({
    highWaterBytes: 1_048_576,
    lowWaterBytes: 393_216,
    criticalBytes: 4_194_304,
  });

  // Non-header payload first is rejected
  const noHeader = guard.ingest(
    {sequenceNumber: 0, isHeaderChunk: false, payload: Buffer.alloc(64, 0xaa)},
    0
  );
  assert.equal(noHeader.accepted, false);
  assert.equal(noHeader.action, 'reject_corrupt');

  // Valid WebM EBML header accepted
  const header = guard.ingest(
    {sequenceNumber: 0, isHeaderChunk: true, payload: WEBM_EBML_HEADER_MAGIC},
    0
  );
  assert.equal(header.accepted, true);
  assert.equal(header.action, 'write');

  // Next sequential chunk accepted
  const chunk1 = guard.ingest(
    {sequenceNumber: 1, isHeaderChunk: false, payload: Buffer.alloc(128, 1)},
    0
  );
  assert.equal(chunk1.accepted, true);

  // Gapped sequence number rejected (no silent stream corruption)
  const gapped = guard.ingest(
    {sequenceNumber: 3, isHeaderChunk: false, payload: Buffer.alloc(128, 2)},
    0
  );
  assert.equal(gapped.accepted, false);
  assert.equal(gapped.action, 'reject_corrupt');

  // Reconnect emitting a fresh WebM header into same pipe is rejected
  const dupHeader = guard.ingest(
    {sequenceNumber: 2, isHeaderChunk: true, payload: WEBM_EBML_HEADER_MAGIC},
    0
  );
  assert.equal(dupHeader.accepted, false);
  assert.equal(dupHeader.action, 'reject_corrupt');
});

test('Container-safe backpressure pauses client without dropping mid-stream slices and aborts cleanly at critical mark', () => {
  const guard = createContainerSafeIngestGuard({
    highWaterBytes: 1_000,
    lowWaterBytes: 400,
    criticalBytes: 4_000,
  });

  assert.equal(
    guard.ingest({sequenceNumber: 0, isHeaderChunk: true, payload: WEBM_EBML_HEADER_MAGIC}, 0)
      .accepted,
    true
  );

  // Above highWater: pause_client, chunk is NOT dropped
  const high = guard.ingest(
    {sequenceNumber: 1, isHeaderChunk: false, payload: Buffer.alloc(200)},
    1_200
  );
  assert.equal(high.accepted, true);
  assert.equal(high.action, 'pause_client');
  assert.equal(guard.getStats().droppedMidStreamSlices, 0);

  // Still throttled between lowWater and highWater
  const mid = guard.ingest(
    {sequenceNumber: 2, isHeaderChunk: false, payload: Buffer.alloc(200)},
    700
  );
  assert.equal(mid.accepted, true);
  assert.equal(mid.action, 'pause_client');

  // Recovers once <= lowWater
  const recovered = guard.ingest(
    {sequenceNumber: 3, isHeaderChunk: false, payload: Buffer.alloc(200)},
    350
  );
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.action, 'write');

  // Critical mark aborts session cleanly to finalize recording instead of corrupting container
  const critical = guard.ingest(
    {sequenceNumber: 4, isHeaderChunk: false, payload: Buffer.alloc(200)},
    4_500
  );
  assert.equal(critical.accepted, false);
  assert.equal(critical.action, 'abort_session');
});

test('Disconnect transitions session cleanly through stop/finalize/upload lifecycle', () => {
  assert.equal(canTransitionSessionState('streaming', 'stopping'), true);
  assert.equal(canTransitionSessionState('stopping', 'finalizing_recording'), true);
  assert.equal(canTransitionSessionState('finalizing_recording', 'uploading_recording'), true);
  assert.equal(canTransitionSessionState('uploading_recording', 'completed'), true);
  // Cannot jump directly back to awaiting_ingest from completed/failed
  assert.equal(canTransitionSessionState('completed', 'awaiting_ingest'), false);
  assert.equal(canTransitionSessionState('failed', 'streaming'), false);
});

test('Unified WebSocket upgrade router dispatches v1 and v2 paths without 404 collision', () => {
  const dispatch = createMockUpgradeRouter();
  assert.deepEqual(dispatch('/api/v1/live/ws'), {status: 101, handler: 'v1_live_ws'});
  assert.deepEqual(dispatch('/api/v1/live/v2/ws'), {status: 101, handler: 'v2_live_ws'});
  assert.deepEqual(dispatch('/api/v1/live/unknown'), {status: 404, handler: 'not_found'});
});
