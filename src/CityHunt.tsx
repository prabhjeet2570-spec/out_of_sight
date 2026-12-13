import { useState } from 'react'
import { CITY_CARDS } from '../shared/city-hunt.mjs'
import { apiRequest, hostedMode } from './api'

export type CityState = {
  bonusSeconds: number
  startedAt: number | null
  endedAt?: number
  wrongGuessBonusSeconds: number
  challenge?: { id: string; venue?: string; kind: 'photo' | 'backtrack'; card: string }
  explore: boolean
}

type Props = {
  city: CityState
  code: string
  phase: string
  hider: boolean
  hand: string[]
  questions: number
  pending: boolean
  now: number
  command: (type: string, payload: Record<string, unknown>) => Promise<void>
}

type Place = { name: string; reason: string; meters: number; url: string }

async function photoForUpload(file: File) {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Photo processing is unavailable')
    for (const size of [640, 480, 320, 200]) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.floor(bitmap.width * scale))
      canvas.height = Math.max(1, Math.floor(bitmap.height * scale))
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const image = canvas.toDataURL('image/jpeg', 0.65)
      if (image.length <= 58000) return image
    }
    throw new Error('Choose a smaller photo')
  } finally {
    bitmap.close()
  }
}

export default function CityHunt({ city, code, phase, hider, hand, questions, pending, now, command }: Props) {
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pair, setPair] = useState<{ challengeId: string; code: string } | null>(null)
  const challenge = city.challenge
  const elapsed = Math.max(0, Math.floor(((city.endedAt ?? now) - (city.startedAt ?? now)) / 1000))

  async function explore() {
    setBusy(true)
    setError('')
    try {
      setPlaces((await apiRequest<{ places: Place[] }>(`/rooms/${code}/city-explore`, 'GET', undefined, {
        'x-session-token': localStorage.getItem('sessionToken') || '',
      })).places)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Nearby places are unavailable')
    } finally {
      setBusy(false)
    }
  }

  async function pairVenue(challengeId: string) {
    const hex = (value: Uint8Array) => Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('')
    const token = hex(crypto.getRandomValues(new Uint8Array(24)))
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
    await command('city-pair', { hash: hex(new Uint8Array(bytes)) })
    setPair({ challengeId, code: `${code}.${token}` })
  }

  async function upload(file: File | undefined) {
    if (!file || !challenge) return
    const challengeId = challenge.id
    setBusy(true)
    setError('')
    try {
      await command('city-photo', { challengeId, photo: await photoForUpload(file) })
    } catch {
      setError('Could not upload this photo. Try a JPEG or PNG.')
    } finally {
      setBusy(false)
    }
  }

  if (phase !== 'seeking' && phase !== 'endgame') return null
  return <section className="phase-action">
    <h2>Citywide hunt</h2>
    <p>Search time {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')} · Hider bonuses {(city.bonusSeconds + city.wrongGuessBonusSeconds) / 60} min</p>
    {phase === 'seeking' && <>
      <p>{questions} answered · {hider&&hand.length>=3?'Hand full (3 cards)':`${3 - questions % 3} until the next curse`}</p>
      {challenge && <div role="status">
        <h3>{CITY_CARDS.find(card => card.id === challenge.card)?.title}</h3>
        <p>If you are on a train, get off at the next stop you can safely exit.</p>
        <p>{challenge.kind === 'backtrack'
          ? 'Go back one stop to the station you just came from.'
          : CITY_CARDS.find(card => card.id === challenge.card)?.task}</p>
        {!hider && challenge.kind === 'backtrack' && <button className="secondary-button" disabled={pending}
          onClick={() => void command('city-backtrack', { challengeId: challenge.id })}>I went back one stop</button>}
        {!hider && challenge.kind === 'photo' && <>
          {challenge.venue && <p>Venue supplied by the demo operator: <strong>{challenge.venue}</strong>.</p>}
          {hostedMode && !challenge.venue && <button className="secondary-button" disabled={busy || pending}
            onClick={() => void pairVenue(challenge.id).catch(() => setError('Could not create a Bilt pairing code'))}>Pair Bilt venue lookup</button>}
          {pair?.challengeId === challenge.id && !challenge.venue && <input readOnly aria-label="Bilt pairing code"
            value={pair.code} onFocus={event => event.currentTarget.select()}/>}
          <label>Upload photo
            <input key={challenge.id} aria-label="Upload photo" type="file" accept="image/*" disabled={busy || pending}
              onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void upload(file) }}/>
          </label>
          <button className="secondary-button" disabled={busy || pending}
            onClick={() => void command('city-skip-photo', { challengeId: challenge.id })}>Skip photo challenge</button>
        </>}
      </div>}
      {hider && <>
        <h3>Curse cards</h3>
        {hand.length ? CITY_CARDS.filter(card => hand.includes(card.id)).map(card => (
          <button className="secondary-button" key={card.id}
            disabled={pending || (card.id !== 'bonus' && !!challenge)}
            onClick={() => void command('play-card', { card: card.id })}>
            {card.title} ({hand.filter(id => id === card.id).length})
          </button>
        )) : <p>Every three questions earns one card.</p>}
        {city.explore && <>
          <h3>Explore nearby</h3>
          <p>Discover places within 500 m of your designated hiding station.</p>
          <button className="secondary-button" disabled={busy || pending} onClick={() => void explore()}>
            {busy ? 'Looking up places…' : 'Find nearby places with String'}
          </button>
          {places && (places.length ? <ul>{places.map(place => <li key={place.url}>
            <a href={place.url} target="_blank" rel="noreferrer">{place.name}</a> · {place.meters} m · {place.reason}
          </li>)}</ul> : <p>No places were found within 500 m.</p>)}
        </>}
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
