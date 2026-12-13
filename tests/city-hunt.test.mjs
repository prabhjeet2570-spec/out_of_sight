import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createAuthority } from '../server/authority.mjs'
import { exploreCityStation, nearbyPlaces } from '../server/string-explore.mjs'
import { publicRoomSnapshot } from '../shared/public-projection.mjs'

const { stations, manifest: dataset } = JSON.parse(readFileSync(new URL('../public/data/stations.json', import.meta.url)))

async function cityRound() {
  const rooms = {}
  let time = 10_000
  const send = async (user, path, body) => {
    const authority = createAuthority({
      rooms, stations, dataset, clock: () => time,
      verifiedUser: { id: user, name: user },
    })
    const response = await authority.handleWeb(new Request(`https://test.local/api/rooms${path}`, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    }))
    return { status: response.status, ...await response.json() }
  }
  const { code } = await send('seeker', '', { route: 'city' })
  const room = rooms[code]
  await send('hider', `/${code}/join`, {})
  assert.equal((await send('extra', `/${code}/join`, {})).status, 409)
  const command = (user, type, payload = {}, id = randomUUID()) => send(user, `/${code}/command`, { id, type, payload })
  const view = user => send(user, `/${code}`)
  assert.equal((await command('seeker', 'start')).state.deadline, null)
  assert.equal((await command('hider', 'lock', { station: '333' })).state.deadline, null)
  return { send, command, view, room, code, tick: ms => { time += ms } }
}

test('citywide questions count across families and support all three curse types', async () => {
  const { command, view, room, code, send, tick } = await cityRound()
  assert.equal((await view('seeker')).state.remaining.length, stations.length)
  assert.equal((await view('seeker')).state.target, undefined)
  assert.equal((await send('seeker', `/${code}/city-explore`)).status, 403)
  assert.equal((await send('hider', `/${code}/city-explore`)).status, 503)
  const transit = id => command('seeker', 'transit', { station: '602', route: '2' }, id)
  await command('seeker', 'checkin', { station: '602' })
  const one = await transit('transit-1')
  assert.match(one.state.answer, /hiding station serves 2/)
  assert.doesNotMatch(one.state.answer, /Wall St/)
  assert.equal((await transit('transit-1')).state.questionCount, 1)
  await command('seeker', 'direction', { station: '602', direction: 'south' })
  assert.equal((await command('seeker', 'radar', { station: '602', km: 5 })).state.answer, 'Yes')
  assert.deepEqual((await view('hider')).state.hand, ['restaurant'])
  const played = await command('hider', 'play-card', { card: 'restaurant' })
  const challengeId = played.state.city.challenge.id
  assert.equal((await transit()).status, 409)
  assert.equal((await command('seeker', 'city-photo', { challengeId, photo: 'invalid' })).status, 409)
  const photo = 'data:image/jpeg;base64,/9j/4AAQ'
  assert.equal((await command('seeker', 'city-photo', { challengeId: 'old-card', photo })).status, 409)
  assert.equal((await command('seeker', 'city-photo', { challengeId, photo })).state.city.challenge, undefined)
  assert.doesNotMatch(JSON.stringify(room), /data:image|lastPhoto/)
  for (let i = 0; i < 6; i++) assert.equal((await transit()).status, 200)
  assert.equal((await view('seeker')).state.questionCount, 9)
  assert.deepEqual((await view('hider')).state.hand, ['bonus', 'backtrack'])
  const backtrack = (await command('hider', 'play-card', { card: 'backtrack' })).state.city.challenge
  assert.equal((await command('hider', 'city-backtrack', { challengeId: backtrack.id })).status, 409)
  assert.equal((await command('seeker', 'city-backtrack', { challengeId: backtrack.id })).state.city.challenge, undefined)
  assert.equal((await command('hider', 'play-card', { card: 'bonus' })).state.city.bonusSeconds, 60)
  tick(900_000)
  assert.equal((await view('seeker')).state.phase, 'seeking')
  await command('seeker', 'checkin', { station: '333' })
  assert.equal((await command('seeker', 'guess', { station: '333' })).state.phase, 'endgame')
  tick(30_000)
  const { captureCode } = (await view('hider')).state
  await command('seeker', 'capture', { action: 'request', code: captureCode })
  const captured = await command('hider', 'capture', { action: 'confirm' })
  assert.equal(captured.state.score, 16 * 60)
  assert.equal(captured.state.result, 'captured')
  const snapshot = publicRoomSnapshot(room, { dataset, stations })
  assert.doesNotMatch(JSON.stringify([snapshot, captured.state]), /data:image|lastPhoto/)
})

test('unlimited guesses add five minutes each and the hand holds at most three cards', async () => {
  const { command, tick, view } = await cityRound()
  for (let i = 0; i < 12; i++) {
    assert.equal((await command('seeker', 'transit', { station: '602', route: '2' })).status, 200)
  }
  assert.equal((await view('hider')).state.hand.length, 3)
  for (const station of ['602', '628', '329', '107']) {
    await command('seeker', 'checkin', { station })
    const guess = await command('seeker', 'guess', { station })
    assert.equal(guess.status, 200)
    assert.equal(guess.state.phase, 'seeking')
  }
  assert.equal((await view('seeker')).state.city.wrongGuessBonusSeconds, 20 * 60)
  tick(900_000)
  await command('seeker', 'checkin', { station: '333' })
  await command('seeker', 'guess', { station: '333' })
  const { captureCode } = (await view('hider')).state
  await command('seeker', 'capture', { action: 'request', code: captureCode })
  const capture = await command('hider', 'capture', { action: 'confirm' })
  assert.equal(capture.state.score, 35 * 60)
  assert.equal(capture.state.resultSummary.guessesUsed, 5)
})

test('String browser discovery parses rendered data and filters places outside 500 metres', async t => {
  const station = { lat: 40.73, lon: -73.99 }
  const elements = [
    { pageid: 1, lat: 40.731, lon: -73.99, title: 'Local park' },
    { pageid: 2, lat: 40.736, lon: -73.99, title: 'Too far' },
    { pageid: 3, lat: 40.73, lon: -73.99, title: 'Example subway station' },
  ]
  assert.deepEqual(nearbyPlaces(station, elements).map(place => place.name), ['Local park'])
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://request.usestring.ai/v1/fetch')
    assert.equal(options.headers.Authorization, 'Bearer test-key')
    const request = JSON.parse(options.body)
    assert.equal(request.actions[0].type, 'wait')
    assert.equal(new URL(request.url).hostname, 'en.wikipedia.org')
    return Response.json({ data: '~~~json\n' + JSON.stringify({ query: { geosearch: elements } }) + '\n~~~', statusCode: 200 })
  })
  assert.deepEqual(await exploreCityStation(station, 'test-key'), nearbyPlaces(station, elements))
})

test('a seeker can skip an active photo curse and keep playing', async () => {
  const { command, room, view } = await cityRound()
  for (let i = 0; i < 3; i++) await command('seeker', 'transit', { station: '602', route: '2' })
  const { state } = await command('hider', 'play-card', { card: 'restaurant' })
  const challengeId = state.city.challenge.id
  assert.equal((await command('hider', 'city-skip-photo', { challengeId })).status, 409)
  assert.equal((await command('seeker', 'city-skip-photo', { challengeId: 'stale' })).status, 409)
  assert.equal((await command('seeker', 'city-skip-photo', { challengeId })).status, 200)
  assert.equal((await view('seeker')).state.city.challenge, undefined)
  assert.equal(room.events.at(-1).type, 'CHALLENGE_SKIPPED')
  assert.equal((await command('seeker', 'transit', { station: '602', route: '2' })).status, 200)
  await command('seeker', 'checkin', { station: '333' })
  assert.equal((await command('seeker', 'guess', { station: '333' })).state.phase, 'endgame')
})
