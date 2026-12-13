const toRadians = degrees => degrees * Math.PI / 180
const EARTH_METERS = 6_371_008.8

export function nearbyPlaces(station, entries) {
  return entries.flatMap(({ lat, lon, title, pageid }) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || typeof title !== 'string' ||
        !title.trim() || /\b(?:subway )?station(?: \(.*\))?$/i.test(title) ||
        !Number.isSafeInteger(pageid) || pageid <= 0) return []
    const a = Math.sin(toRadians(lat - station.lat) / 2) ** 2 +
      Math.cos(toRadians(station.lat)) * Math.cos(toRadians(lat)) *
      Math.sin(toRadians(lon - station.lon) / 2) ** 2
    const meters = 2 * EARTH_METERS * Math.asin(Math.sqrt(Math.min(1, a)))
    return meters <= 500 ? [{
      name: title.trim().slice(0, 120),
      reason: 'Read about this nearby site before heading out.',
      meters: Math.round(meters),
      url: `https://en.wikipedia.org/?curid=${pageid}`,
    }] : []
  }).sort((a, b) => a.meters - b.meters).slice(0, 5)
}

export async function exploreCityStation(station, apiKey) {
  if (!apiKey || !station) throw new Error('String discovery requires configuration')
  const source = new URL('https://en.wikipedia.org/w/api.php')
  source.search = new URLSearchParams({
    action: 'query', list: 'geosearch', gscoord: `${station.lat}|${station.lon}`,
    gsradius: '500', gslimit: '20', format: 'json',
  }).toString()
  const response = await fetch('https://request.usestring.ai/v1/fetch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: source.toString(), format: 'markdown', markdownMode: 'full',
      actions: [{ type: 'wait', selector: 'pre', state: 'attached', timeout: 5000 }] }),
    signal: AbortSignal.timeout(25000),
  })
  if (!response.ok) throw new Error('String could not open the discovery source')
  const { data, partial, statusCode } = await response.json()
  if (partial || statusCode >= 400 || typeof data !== 'string') throw new Error('Discovery source is unavailable')
  const start = data.indexOf('{')
  const end = data.lastIndexOf('}')
  const result = JSON.parse(data.slice(start, end + 1))
  if (!Array.isArray(result.query?.geosearch)) throw new Error('Discovery response has no places')
  return nearbyPlaces(station, result.query.geosearch)
}
