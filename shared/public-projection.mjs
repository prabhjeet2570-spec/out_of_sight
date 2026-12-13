import { ROUTE_CANDIDATE_IDS, ROUTE_MEETUP_NOTICE, ROUTE_START_ID } from './route.mjs'

const eventFields = [
  'seq', 'type', 'at', 'by', 'snapshotVersion', 'snapshotRemaining',
  'snapshotExcluded', 'answer', 'family', 'candidateCount', 'yes',
  'referenceStation', 'radiusMeters', 'km', 'owner', 'stations', 'coordinates', 'route',
  'direction', 'deadline', 'expiresAt', 'reason', 'score',
]

function pick(source, fields) {
  const output = {}
  for (const field of fields) {
    if (Object.hasOwn(source, field)) output[field] = source[field]
  }
  return output
}

export function publicEvent(event) {
  return pick(event, eventFields)
}

/**
 * Safe for every room member, including read-only spectators.
 * @param {Record<string, any>} room
 * @param {{dataset: object, stations: object[], roomId?: string}} context
 */
export function publicRoomSnapshot(room, { dataset, stations, roomId = undefined }) {
  const terminal = ['complete', 'void'].includes(room.phase)
  return {
    ...(roomId ? { roomId } : {}),
    code: room.code,
    phase: room.phase,
    mode: room.city ? 'Citywide subway hunt' : room.bilt ? 'Bilt subway hunt' : room.mode === 'route' ? 'route rehearsal · physical locations not vetted' : 'virtual demo · official station complexes',
    ...(room.mode === 'route' ? { route: { startStation: ROUTE_START_ID, candidateIds: [...ROUTE_CANDIDATE_IDS], ...(room.phase === 'endgame' || terminal ? { meetupNotice: ROUTE_MEETUP_NOTICE } : {}) } } : {}),
    dataset,
    stations,
    candidates: (room.remaining || []).length,
    deadline: room.deadline ?? null,
    clues: (room.clues || []).map(clue => pick(clue, [
      'seq', 'type', 'at', 'by', 'answer', 'family', 'candidateCount',
    ])),
    events: (room.events || []).map(publicEvent),
    results: terminal ? pick({
      outcome: room.result,
      score: room.score,
      voidReason: room.voidReason,
      target: room.target,
      completedAt: room.lastResult?.completedAt,
    }, ['outcome', 'score', 'voidReason', 'target', 'completedAt']) : null,
  }
}

/** Role-aware response starts from an existing allowlisted player view. */
export function withRoomIdentity(roomId, playerProjection) {
  if (!playerProjection || typeof playerProjection !== 'object' || Array.isArray(playerProjection)) {
    throw new TypeError('Player projection must be an object')
  }
  return { ...playerProjection, roomId }
}
