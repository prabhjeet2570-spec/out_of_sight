const MAX_BODY_BYTES = 64 * 1024
const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
}
import { createHash } from "node:crypto"
import { pairHash } from "../../../server/bilt-route.mjs"
import { biltCheckout, checkoutLaunch, checkoutStatus } from "../../../server/bilt-checkout.mjs"
import { RoomStorage, type LoadedRoom } from "./storage.ts"
import { createAuthority } from "../../../server/authority.mjs"
import { publicEvent, publicRoomSnapshot } from "../../../shared/public-projection.mjs"
import { viewerState } from "../../../shared/authority-cas.mjs"
import stationData from "../../../public/data/stations.json" with { type: "json" }

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function pathAllowed(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("/api/")) return false
  // Keep the legacy JSON API surface, but never allow arbitrary PostgREST paths.
  return path === "/api/health"
    || path === "/api/session"
    || path === "/api/home/rooms"
    || path === "/api/practice"
    || path === "/api/practice/capture"
    || path === "/api/rooms"
    || /^\/api\/rooms\/[A-Z0-9]{6}(?:\/(?:join|command|spectator-invite|bilt-publish|bilt-checkout|bilt-status|city-explore))?$/.test(path)
    || /^\/api\/spectators\/[A-Z0-9]{6}\.[A-Za-z0-9_-]+$/.test(path)
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...JSON_HEADERS,
        "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
        "access-control-allow-methods": "POST, OPTIONS",
      },
    })
  }
  if (request.method !== "POST") return json(405, { error: "Method not allowed" })

  const authorization = request.headers.get("authorization") ?? ""
  if (!/^Bearer \S+$/.test(authorization)) return json(401, { error: "Authentication required" })

  const supabaseUrl = Deno.env.get("SUPABASE_URL")
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  if (!supabaseUrl || !anonKey || !serviceKey) return json(500, { error: "Server is not configured" })

  // Resolve identity with Auth, rather than trusting user-supplied IDs or JWT claims.
  const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, authorization },
  })
  if (!authResponse.ok) return json(401, { error: "Invalid or expired session" })
  const user = await authResponse.json()
  if (typeof user?.id !== "string") return json(401, { error: "Invalid or expired session" })

  const length = Number(request.headers.get("content-length") ?? 0)
  if (length > MAX_BODY_BYTES) return json(413, { error: `Request body exceeds ${MAX_BODY_BYTES} bytes` })
  let input: { path?: unknown; method?: unknown; body?: unknown }
  try {
    const raw = await request.text()
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return json(413, { error: `Request body exceeds ${MAX_BODY_BYTES} bytes` })
    }
    input = JSON.parse(raw)
  } catch {
    return json(400, { error: "Invalid JSON" })
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return json(400, { error: "Request body must be a JSON object" })
  }
  if (!pathAllowed(input.path)) return json(404, { error: "Not found" })
  if (input.method !== "GET" && input.method !== "POST") return json(400, { error: "Invalid API method" })
  if (input.method === "GET" && input.body != null) return json(400, { error: "GET requests cannot include a body" })
  if (input.method === "POST" && input.body != null
    && (!input.body || typeof input.body !== "object" || Array.isArray(input.body))) {
    return json(400, { error: "Request body must be a JSON object" })
  }

  const storage = new RoomStorage(supabaseUrl, serviceKey)
  const inputBody = input.body && typeof input.body === "object" && !Array.isArray(input.body)
    ? input.body as Record<string, unknown>
    : {}
  const dataset = stationData.manifest
  const stations = stationData.stations
  const requestTime = Date.now()


  const callLegacy = async (
    path: string,
    method: string,
    body: Record<string, unknown>,
    aggregate?: Record<string, unknown>,
    roomCodeOverride?: string,
    trustedBilt = false,
  ) => {
    const rooms: Record<string, Record<string, unknown>> = {}
    const code = path.match(/^\/api\/rooms\/([A-Z0-9]{6})/)?.[1] ?? roomCodeOverride
    if (aggregate && code) rooms[code] = structuredClone(aggregate)
    const authority = createAuthority({
      rooms,
      dataset,
      stations,
      persist: async () => {},
      verifiedUser: { id: user.id, name: typeof body.name === "string" ? body.name : "Guest" },
      trustedBilt,
      clock: trustedBilt ? Date.now : () => requestTime,
      config: {
        STRING_API_KEY: Deno.env.get("STRING_API_KEY"),
        QUESTION_COOLDOWN_MS: Deno.env.get("QUESTION_COOLDOWN_MS") ?? "5000",
        CAPTURE_CODE_MS: Deno.env.get("CAPTURE_CODE_MS") ?? "60000",
        CAPTURE_REQUEST_MS: Deno.env.get("CAPTURE_REQUEST_MS") ?? "30000",
        ROUND_CAP_MS: Deno.env.get("ROUND_CAP_MS") ?? "120000",
        HIDING_MS: Deno.env.get("HIDING_MS") ?? "15000",
        SIGNAL_JAM_MS: Deno.env.get("SIGNAL_JAM_MS") ?? "60000",
        PAUSE_BUDGET_MS: Deno.env.get("PAUSE_BUDGET_MS") ?? "300000",
      },
    })
    const response = await authority.handleWeb(new Request(`https://authority.local${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    }))
    const responseBody = await response.json() as Record<string, unknown>
    const returnedCode = code ?? (typeof responseBody.code === "string" ? responseBody.code : undefined)
    return { response, body: responseBody, room: returnedCode ? rooms[returnedCode] : undefined }
  }

  if (input.path === "/api/health" && input.method === "GET") return json(200, { ok: true })

  if (input.path === "/api/session" && input.method === "POST") {
    const { response, body } = await callLegacy(input.path, input.method, inputBody)
    return json(response.status, body)
  }

  if (input.path === "/api/home/rooms" && input.method === "GET") {
    try {
      const memberships = await storage.listUserRooms(user.id)
      return json(200, {
        rooms: memberships.map(room => ({
          code: room.code,
          phase: (room.snapshot as Record<string, unknown> | null)?.phase ?? "lobby",
          role: room.role,
          host: room.host,
          updatedAt: room.updated_at,
        })),
      })
    } catch (error) {
      console.error("list_user_rooms failed", error)
      return json(503, { error: "Room list unavailable" })
    }
  }

  if ((input.path === "/api/rooms" || input.path === "/api/practice") && input.method === "POST") {
    const { response, body, room } = await callLegacy(input.path, input.method, inputBody)
    if (!response.ok || !room || typeof body.code !== "string") return json(response.status, body)
    try {
      const created = await storage.create({
        code: body.code,
        userId: user.id,
        memberKind: "player",
        datasetVersion: dataset.version,
        state: room,
        snapshot: publicRoomSnapshot(room, {
          dataset,
          stations: publicStations(stations),
        }),
      })
      const state = body.state && typeof body.state === "object"
        ? viewerState(created.id, body.state as Record<string, unknown>)
        : body.state
      return json(response.status, { ...body, state })
    } catch (error) {
      console.error("create_room failed", error)
      return json(503, { error: "Room could not be created" })
    }
  }

  const spectatorMatch = input.path.match(/^\/api\/spectators\/([A-Z0-9]{6})\.([A-Za-z0-9_-]+)$/)
  if (spectatorMatch && input.method === "GET") {
    try {
      const loaded = await storage.loadForJoin(spectatorMatch[1])
      const { response, body } = await callLegacy(
        input.path,
        input.method,
        inputBody,
        loaded.authority,
        spectatorMatch[1],
      )
      const safeState = body.state && typeof body.state === "object"
        ? viewerState(loaded.id, body.state as Record<string, unknown>)
        : body.state
      return json(response.status, { ...body, ...(safeState ? { state: safeState } : {}) })
    } catch (error) {
      const status = storageErrorStatus(error)
      return json(status === 404 ? 404 : 503, {
        error: status === 404 ? "Valid spectator invitation required" : "Spectator state unavailable",
      })
    }
  }
  const roomMatch = input.path.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(join|command|spectator-invite|bilt-publish|bilt-checkout|bilt-status|city-explore))?$/)
  const practiceCapture = input.path === "/api/practice/capture" && input.method === "POST"
  const requestedCode = practiceCapture && typeof inputBody.code === "string"
    ? inputBody.code.toUpperCase()
    : null
  if (practiceCapture && !/^[A-Z0-9]{6}$/.test(requestedCode || "")) {
    return json(400, { error: "Invalid practice room code" })
  }
  if (roomMatch || practiceCapture) {
    if (roomMatch?.[2]?.startsWith("bilt-") && input.method !== "POST") return json(405, { error: "Method not allowed" })
    const code = roomMatch?.[1] ?? requestedCode!
    const action = roomMatch?.[2]
    let cityPairing = false
    if (action === "bilt-publish" && input.method === "POST") {
      const { pair, venue } = inputBody
      if (typeof pair !== "string" || !/^[a-f0-9]{48}$/.test(pair) ||
        typeof venue !== "string" || !venue.trim() || venue.length > 100) {
        return json(400, { error: "Invalid pairing request" })
      }
      try {
        const candidate = await storage.loadForJoin(code)
        cityPairing = Boolean(candidate.authority.city)
        const pairing = ((cityPairing ? candidate.authority.city : candidate.authority.bilt) as BiltRoom | undefined)?.pair
        if (!pairing || pairing.expiresAt <= Date.now() || pairing.hash !== pairHash(pair)) {
          return json(403, { error: "Invalid or expired pairing code" })
        }
        user.id = pairing.seeker
      } catch {
        return json(403, { error: "Invalid or expired pairing code" })
      }
    }
    let loaded: LoadedRoom
    let joiningNewMember = false
    try {
      loaded = await storage.load(code, user.id)
    } catch (error) {
      if (action === "join" && storageErrorStatus(error) === 403) {
        try {
          loaded = await storage.loadForJoin(code)
          joiningNewMember = true
        } catch (lookupError) {
          return json(storageErrorStatus(lookupError) === 404 ? 404 : 503, {
            error: storageErrorStatus(lookupError) === 404 ? "Room not found" : "Room lookup unavailable",
          })
        }
      } else {
        return json(storageErrorStatus(error) === 404 ? 404 : 403, {
          error: storageErrorStatus(error) === 404 ? "Room not found" : "Room membership required",
        })
      }
    }

    if (action === "join" && input.method === "POST") {
      for (let attempt = 0; attempt < 5; attempt++) {
        const oldState = structuredClone(loaded.authority)
        const { response, body, room } = await callLegacy(input.path, input.method, inputBody, oldState)
        if (!room) return json(response.status, body)
        const state = body.state && typeof body.state === "object"
          ? viewerState(loaded.id, body.state as Record<string, unknown>)
          : body.state
        const resultBody = { ...body, ...(state ? { state } : {}) }

        // Existing members simply reconnect. New members are committed only
        // through the atomic join+state RPC; never create membership before
        // gameplay validation or in a separate transaction from the CAS.
        if (!joiningNewMember || response.status !== 201) {
          return json(response.status, resultBody)
        }
        try {
          const safeStations = publicStations(stations)
          const committed = await storage.joinWithState({
            code,
            userId: user.id,
            expectedStateVersion: loaded.state_version,
            commandId: `join:${user.id}:${loaded.state_version}`,
            state: room,
            snapshot: publicRoomSnapshot(room, { dataset, stations: safeStations, roomId: loaded.id }),
            events: safeEventsAfter(room, oldState),
            members: roomMembers(room),
            result: resultBody,
          })
          return json(response.status, committed.result && typeof committed.result === "object"
            ? committed.result as Record<string, unknown>
            : resultBody)
        } catch (error) {
          if (!storageErrorIsConflict(error)) {
            console.error("join_room_state failed", error)
            return json(503, { error: "Room join could not be committed" })
          }
          try {
            loaded = await storage.loadForJoin(code)
          } catch {
            return json(409, { error: "Room changed concurrently; retry joining" })
          }
        }
      }
      return json(409, { error: "Room changed concurrently; retry joining" })
    }

    async function apply(path: string, method: string, payload: Record<string, unknown>, trusted = false) {
      const commandId = typeof payload.id === "string" && path.endsWith("/command")
        ? (trusted ? `server:${payload.id}` : `player:${createHash("sha256").update(payload.id).digest("hex")}`)
        : `${method.toLowerCase()}:${code}:${loaded.state_version}:${user.id}`
      for (let attempt = 0; attempt < 5; attempt++) {
        const original = structuredClone(loaded.authority)
        const { response, body, room } = await callLegacy(
          path,
          method,
          payload,
          original,
          practiceCapture ? code : undefined,
          trusted,
        )
        if (!room) return json(response.status, body)
        const state = body.state && typeof body.state === "object"
          ? viewerState(loaded.id, body.state as Record<string, unknown>)
          : body.state
        const resultBody = { ...body, ...(state ? { state } : {}) }
        if (JSON.stringify(room) === JSON.stringify(loaded.authority)) {
          return json(response.status, resultBody)
        }
        const newEvents = safeEventsAfter(room, loaded.authority)
        const safeStationList = publicStations(stations)
        const publicSnapshot = publicRoomSnapshot(room, { dataset, stations: safeStationList, roomId: loaded.id })
        const members = roomMembers(room)
        try {
          const committed = await storage.commit({
            roomId: loaded.id,
            userId: user.id,
            expectedStateVersion: loaded.state_version,
            commandId,
            state: room,
            snapshot: publicSnapshot,
            events: newEvents,
            members,
            result: resultBody,
          })
          if (trusted) loaded = await storage.load(code, user.id)
          if (committed.duplicate === true) {
            const duplicateResult = committed.result && typeof committed.result === "object"
              ? committed.result as Record<string, unknown>
              : committed
            return json(response.status, { ...duplicateResult, duplicate: true })
          }
          return json(response.status, resultBody)
        } catch (error) {
          if (!storageErrorIsConflict(error)) {
            console.error("commit_room failed", storageErrorStatus(error))
            return json(503, { error: "Room state could not be committed" })
          }
          try {
            loaded = await storage.load(code, user.id)
          } catch {
            return json(409, { error: "Room membership changed; retry the request" })
          }
        }
      }
      return json(409, { error: "Room changed concurrently; retry the request" })
    }

    const roomCommand = (type: string, payload: Record<string, unknown>, id = crypto.randomUUID() as string) =>
      apply(`/api/rooms/${code}/command`, "POST", { id, type, payload }, true)

    if (action === "bilt-publish" && input.method === "POST") {
      const result = await roomCommand(cityPairing ? "city-venue" : "bilt-venue", inputBody)
      return result.ok ? json(200, { linked: true }) : json(result.status, { error: "Venue could not be linked" })
    }

    if ((action === "bilt-checkout" || action === "bilt-status") && input.method === "POST") {
      const client = Deno.env.get("BILT_CHECKOUT_CLIENT_ID")
      const secret = Deno.env.get("BILT_CHECKOUT_CLIENT_SECRET")
      const app = Deno.env.get("BILT_GAME_URL")
      const member = (loaded.authority.players as Array<{ id: string; role: string; departedAt?: number }>).find(p => p.id === user.id)
      if (!loaded.authority.bilt || member?.role !== "seeker" || member.departedAt) return json(403, { error: "Active route seeker required" })
      if (!client || !secret || !app) return json(503, { error: "Bilt staging checkout is unavailable. You can keep seeking." })
      const currentAttempt = () => (loaded.authority.bilt as BiltRoom).attempt
      const launch = action === "bilt-checkout"
      try {
        const returnUrl = new URL(app)
        if (returnUrl.protocol !== "https:") throw new Error("Invalid game URL")
        returnUrl.search = new URLSearchParams({ room: code, bilt_return: "1" }).toString()
        if (launch && (!currentAttempt() || ["failed", "canceled", "expired"].includes(currentAttempt()!.status))) {
          const reserved = await roomCommand("bilt-checkout", {
            status: "reserved", order: `oos_${crypto.randomUUID()}`, integration: client,
          })
          if (!reserved.ok) return reserved
        }
        let attempt = currentAttempt()
        if (!attempt) return json(200, { status: "available" })
        if (attempt.seeker !== user.id || attempt.integration !== client) return json(409, { error: "Checkout configuration changed" })
        if (launch && (loaded.authority.phase !== "seeking" || Number(loaded.authority.deadline) <= Date.now())) {
          return json(409, { error: "The search has ended" })
        }
        const provider = { client, secret, attempt, returnUrl: returnUrl.toString() }
        if (attempt.status === "reserved" && launch) {
          const data = await biltCheckout({ ...provider, create: true })
          if (typeof data.sessionId !== "string" || typeof data.launchCode !== "string" || data.orderId !== attempt.order) {
            throw new Error("Invalid checkout session")
          }
          const saved = await roomCommand("bilt-checkout", {
            status: "pending", order: attempt.order, session: data.sessionId, launchCode: data.launchCode,
            launchExpires: typeof data.launchCodeExpiresAt === "string" ? data.launchCodeExpiresAt : "",
          }, `bilt-session:${attempt.order}`)
          if (!saved.ok) return saved
          attempt = currentAttempt()!
        } else if (attempt.status === "pending" && !launch) {
          const data = await biltCheckout({ ...provider, create: false })
          const status = checkoutStatus(data, attempt, Deno.env.get("BILT_CHECKOUT_MERCHANT_ID"))
          if (status === "unverified") return json(409, { error: "Bilt could not verify this order. You can keep seeking." })
          if (status !== "pending") {
            const verified = await roomCommand("bilt-checkout", {
              status, order: attempt.order, ...(status === "confirmed" ? { payment: data.checkoutPaymentId } : {}),
            }, `bilt-result:${attempt.order}:${status}`)
            if (!verified.ok) return verified
            attempt = currentAttempt()!
          }
        }
        return json(200, { status: attempt.status, ...(launch ? { url: checkoutLaunch(attempt) } : {}) })
      } catch {
        return json(502, { error: "Bilt staging checkout could not be reached. You can check again or keep seeking." })
      }
    }
    return apply(input.path, input.method, inputBody)
  }
  return json(501, { error: "Hosted route requires additional storage integration" })
})

function storageErrorStatus(error: unknown): number | undefined {
  return error && typeof error === "object" ? (error as { status?: number }).status : undefined
}

function storageErrorIsConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const value = error as { status?: number; detail?: string }
  return value.status === 409 || value.status === 500 && value.detail?.includes("state_version_conflict") === true
}

function publicStations(stations: Array<Record<string, unknown>>) {
  return stations.map(station => ({
    id: station.id,
    name: station.displayName || station.name,
    lat: station.lat,
    lon: station.lon,
    borough: station.borough,
    services: station.services,
  }))
}

function safeEventsAfter(room: Record<string, unknown>, oldState: Record<string, unknown>) {
  const oldSeq = Number(oldState.seq || 0)
  return ((room.events as Array<Record<string, unknown>>) || [])
    .filter(event => Number(event.seq) > oldSeq)
    .map(event => {
      const safe = publicEvent(event) as Record<string, unknown>
      const { type, seq: _seq, ...payload } = safe
      return { kind: String(type), payload }
    })
}

function roomMembers(room: Record<string, unknown>) {
  return ((room.players as Array<Record<string, unknown>>) || [])
    .filter(player => typeof player.id === "string" && /^[0-9a-f-]{36}$/i.test(player.id))
    .map(player => ({
      user_id: player.id as string,
      member_kind: "player" as const,
      active: !player.departedAt,
    }))
}

type BiltRoom = {
  pair?: { hash: string; seeker: string; expiresAt: number }
  attempt?: {
    order: string
    seeker: string
    integration: string
    status: string
    session?: string
    subtotalCents: number
    currency: string
    launchCode?: string
    launchExpires?: string
  }
}
