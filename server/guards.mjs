export const MAX_BODY_BYTES = 64 * 1024

const commandFields = {
  leave: [],
  'city-pair': ['hash'],
  'city-venue': ['venue', 'pair'],
  'city-backtrack': ['challengeId'],
  'city-skip-photo': ['challengeId'],
  'city-photo': ['challengeId', 'photo'],
  'bilt-prepare': ['station'],
  'bilt-clue': ['choice'],
  'bilt-open': [],
  'bilt-pair': ['hash'],
  'bilt-venue': ['venue', 'pair'],
  'bilt-arrive': [],
  'bilt-checkout': ['status', 'order', 'integration', 'session', 'launchCode', 'launchExpires', 'payment'],
  start: [],
  lock: ['station'],
  radar: ['station', 'km'],
  direction: ['station', 'direction'],
  transit: ['station', 'route'],
  lasso: ['coordinates'],
  undo: [],
  checkin: ['station'],
  guess: ['station'],
  'play-card': ['card'],
  capture: ['action', 'code'],
  'next-round': [],
  rematch: [],
  pause: ['reason'],
  resume: [],
  'end-session': [],
  'configure-schedule': ['roundsPerPlayer', 'headStartMs', 'seekingCapMs', 'transitionBufferMs', 'durationCeilingMs'],
  'configure-route': ['mode'],
  'choose-clue': ['optionId'],
}

export function validateCommandBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Command must be an object'
  if (Object.keys(body).some(key => !['id', 'type', 'payload'].includes(key))) return 'Unexpected command field'
  if (typeof body.id !== 'string' || body.id.length < 1 || body.id.length > 100) return 'Command id must be 1–100 characters'
  if (typeof body.type !== 'string' || !Object.hasOwn(commandFields, body.type)) return 'Unknown command'
  if (body.payload !== undefined && (!body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload))) return 'Command payload must be an object'
  const payload = body.payload || {}
  const allowed = new Set(commandFields[body.type])
  if (Object.keys(payload).some(key => !allowed.has(key))) return 'Unexpected command payload field'
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'coordinates') {
      if (!Array.isArray(value) || value.length > 80 || value.some(point => !Array.isArray(point) || point.length !== 2 || point.some(n => typeof n !== 'number' || !Number.isFinite(n)))) return 'Invalid polygon coordinates'
    } else if (key === 'km') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'Invalid km'
    } else if (['roundsPerPlayer', 'headStartMs', 'seekingCapMs', 'transitionBufferMs', 'durationCeilingMs'].includes(key)) {
      if (!Number.isSafeInteger(value)) return `Invalid ${key}`
    } else {
      if (typeof value !== 'string') return `Invalid ${key}`
      if (value.length > (key === 'photo' ? 58000 : key === 'launchCode' ? 2048 : key === 'reason' ? 160 : 100)) return `${key} is too long`
    }
  }
  return null
}

export function createWindowLimiter({ limit, windowMs, now = Date.now }) {
  const buckets = new Map()
  return key => {
    const time = now()
    let bucket = buckets.get(key)
    if (!bucket || time - bucket.startedAt >= windowMs) {
      bucket = { startedAt: time, count: 0 }
      buckets.set(key, bucket)
    }
    if (bucket.count >= limit) return Math.max(1, Math.ceil((windowMs - (time - bucket.startedAt)) / 1000))
    bucket.count++
    if (buckets.size > 10000) for (const [id, item] of buckets) if (time - item.startedAt >= windowMs) buckets.delete(id)
    return 0
  }
}
