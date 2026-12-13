import { CITY_CARDS } from '../shared/city-hunt.mjs'
import { exploreCityStation } from './string-explore.mjs'
import { BILT_BOARD, BILT_MEETUPS, BILT_START, BILT_ROUND_MS, pairHash, routeClueOptions as biltClueOptions, publishRouteClue as publishBiltClue } from './bilt-route.mjs'
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { pointInPolygon, validatePolygonRing } from '../shared/polygon.mjs'
import { createWindowLimiter, MAX_BODY_BYTES, validateCommandBody } from './guards.mjs'
import { DEFAULT_SESSION_SCHEDULE, scheduleForRoom, validateSessionSchedule } from '../shared/session-schedule.mjs'
import { ROUTE_CANDIDATE_IDS, ROUTE_CHOICE_MS, ROUTE_MEETUP_MS, ROUTE_MEETUP_NOTICE, ROUTE_SEEKING_MS, ROUTE_START_ID, routeClueOptions } from '../shared/route.mjs'

/** @param {{rooms?: Record<string, any>, sessions?: Record<string, any>, dataset: any, stations: any[], persist?: () => Promise<void>, verifiedUser?: {id: string, name: string} | null, config?: Record<string, string | undefined>, remoteAddress?: string, trustedBilt?: boolean, clock?: () => number}} options */
export function createAuthority({ rooms = {}, sessions = rooms._meta?.sessions || {}, dataset, stations, persist = async () => {}, verifiedUser = null, config = globalThis.process?.env || {}, remoteAddress = 'unknown', trustedBilt = false, clock = Date.now }) {
const HIDE_RADIUS_M=500,GUESS_LOCK_MS=15000,QUESTION_COOLDOWN_MS=Number(config.QUESTION_COOLDOWN_MS||5000),CAPTURE_CODE_MS=Number(config.CAPTURE_CODE_MS||60000),CAPTURE_REQUEST_MS=Number(config.CAPTURE_REQUEST_MS||30000),ROUND_CAP_MS=Number(config.ROUND_CAP_MS||120000),HIDING_MS=Number(config.HIDING_MS||15000),SIGNAL_JAM_MS=Number(config.SIGNAL_JAM_MS||60000),PAUSE_BUDGET_MS=Number(config.PAUSE_BUDGET_MS||300000)
const legacySchedule={...DEFAULT_SESSION_SCHEDULE,headStartMs:HIDING_MS,seekingCapMs:ROUND_CAP_MS,roundsPerPlayer:1}
const distanceMeters=(a,b)=>{
 const rad=n=>n*Math.PI/180,R=6371008.8,dLat=rad(a.lat-b.lat),dLon=rad(a.lon-b.lon)
 const h=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLon/2)**2
 return 2*R*Math.asin(Math.min(1,Math.sqrt(h)))
}
const stationFor=id=>stations.find(s=>s.id===String(id))
function validateLasso(input){
 const ring=validatePolygonRing(input)
 if(!ring||ring.some(([lon,lat])=>lon< -74.2||lon> -73.6||lat<40.4||lat>41.0))return null
 return ring
}
const publicStations=stations.map(s=>({id:s.id,name:s.displayName||s.name,lat:s.lat,lon:s.lon,borough:s.borough,services:s.services}))
const allowJoinByIp=createWindowLimiter({limit:40,windowMs:60000})
const allowJoinByRoom=createWindowLimiter({limit:8,windowMs:60000})
for(const [roomCode,room] of Object.entries(rooms)){
 if(roomCode==='_meta')continue
 room.manualExclusions=room.manualExclusions||[]
 room.legacyExcluded=room.legacyExcluded||[]
 const uniqueSeeker=(playerName)=>{const matches=(room.players||[]).filter(player=>player.name===playerName&&player.role==='seeker');return matches.length===1?matches[0].id:null}
 for(const area of room.manualExclusions)if(!area.byId)area.byId=uniqueSeeker(area.by)
 if(!room.ownershipMigrationV1){
  const lassoStack=[]
  for(const entry of room.events||[]){
   if(entry.type==='LASSO')lassoStack.push({stationIds:entry.stations||[],by:entry.by})
   else if(entry.type==='UNDO'){
    if(Array.isArray(entry.stations)){
     const ids=entry.stations.slice().sort().join(',')
     const index=lassoStack.findLastIndex(area=>area.stationIds.slice().sort().join(',')===ids)
     if(index>=0)lassoStack.splice(index,1)
    }else lassoStack.pop()
   }
  }
  for(const stationIds of room.excluded||[]){
   if(!Array.isArray(stationIds))continue
   const ids=stationIds.map(String),signature=ids.slice().sort().join(',')
   const index=lassoStack.findLastIndex(area=>area.stationIds.slice().sort().join(',')===signature)
   const historic=index>=0?lassoStack.splice(index,1)[0]:null
   const by=historic?.by||null
   room.manualExclusions.push({coordinates:[],stationIds:ids,by,byId:uniqueSeeker(by),legacy:true})
  }
  const migratedIds=new Set(room.manualExclusions.filter(area=>area.legacy).flatMap(area=>area.stationIds))
  room.legacyExcluded=room.legacyExcluded.filter(id=>!migratedIds.has(id))
  room.ownershipMigrationV1=true
 }
 room.clues=room.clues||room.events?.filter(event=>['RADAR','DIRECTION','TRANSIT'].includes(event.type))||[]
 room.questionCount=room.questionCount??room.clues.length
 room.lastQuestionAt=room.lastQuestionAt??room.lastRadarAt??0
 room.roster=room.roster||room.players.map(player=>player.id)
 room.hiderOrder=room.hiderOrder||[room.players.find(player=>player.role==='hider')?.id,...room.players.filter(player=>player.role!=='hider').map(player=>player.id)].filter(Boolean)
 room.roundIndex=room.roundIndex??0
 room.roundsCompleted=room.roundsCompleted??0
 room.roundHistory=room.roundHistory||[]
  room.scores=room.scores||{}
  room.activeHiderId=room.activeHiderId||room.players.find(player=>player.role==='hider')?.id
  room.schedule=room.schedule||null
  room.mode=room.mode||'virtual'
  if(room.city)delete room.city.lastPhoto
}
rooms._meta={sessions}
const json=(res,status,obj)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*'});res.end(JSON.stringify(obj))}
const safeName=value=>String(value||'Guest').trim().replace(/\s+/g,' ').slice(0,24)||'Guest'
const newSession=(name,id=randomUUID())=>{
 const token=randomBytes(32).toString('base64url')
 const record={id,name:safeName(name),createdAt:new Date(clock()).toISOString()}
 sessions[createHash('sha256').update(token).digest('hex')]=record
 return {token,...record}
}
const sessionFromRequest=req=>{
  if(verifiedUser)return {id:verifiedUser.id,name:safeName(verifiedUser.name||'Guest'),token:''}
  const token=req.headers['x-session-token']
 const tokenHash=token&&createHash('sha256').update(token).digest('hex')
 if(tokenHash&&sessions[tokenHash])return {token,...sessions[tokenHash]}
 const legacy=req.headers['x-player-id']
 if(legacy){const found=Object.entries(sessions).find(([,session])=>session.id===legacy);if(found)return newSession(found[1].name,legacy)}
 return null
}
const sessionFor=(req,name)=>{
 const existing=sessionFromRequest(req)
 if(existing)return existing
 return newSession(name)
}
function finalizeRound(room,outcome,score,now=clock(),reason=null){
 if(room.bilt||room.city){room.sessionComplete=true;room.deadline=null}
 room.phase=outcome==='void'?'void':'complete'
 room.result=outcome;room.score=score;room.voidReason=reason
 room.captureCode=null;room.captureRequest=null
  const hiderId=room.activeHiderId||room.players.find(player=>player.role==='hider')?.id
  const result={round:(room.roundIndex||0)+1,hiderId,target:room.target,outcome,score,voidReason:reason,completedAt:new Date(now).toISOString(),clues:(room.clues||[]).map(clue=>({...clue}))}
  result.guessesUsed=room.city?Object.values(room.guessesByPlayer||{}).reduce((count,used)=>count+used,0):3-room.guesses
  result.guessesByPlayer={...room.guessesByPlayer}
 room.lastResult=result;room.roundHistory=room.roundHistory||[];room.roundHistory.push(result)
 if(outcome!=='void'){
  room.scores=room.scores||{};room.scores[hiderId]=room.scores[hiderId]||[];room.scores[hiderId].push(score)
  room.roundsCompleted=(room.roundsCompleted||0)+1
   room.sessionComplete=!!room.bilt||!!room.city||room.roundsCompleted>=(room.plannedTurns||(room.roster||room.players).length)
 }
}
const resetForNextRound=(room,now)=>{
 if(room.phase==='complete')room.roundIndex++
 if(room.roundIndex>=room.hiderOrder.length){room.sessionComplete=true;return false}
 const hiderId=room.hiderOrder[room.roundIndex]
 room.activeHiderId=hiderId
 for(const player of room.players)player.role=player.id===hiderId?'hider':'seeker'
  const schedule=scheduleForRoom(room,legacySchedule)
   room.phase='hiding';room.target=null;room.deadline=room.city||room.mode==='route'?null:now+schedule.headStartMs;room.seekingStartedAt=null
  room.remaining=room.mode==='route'?[...ROUTE_CANDIDATE_IDS]:stations.map(station=>station.id);room.manualExclusions=[];room.legacyExcluded=[]
  room.guesses=3;room.guessesByPlayer={};room.lockUntil=0;room.radarBlockedUntil=0;room.checkins={};room.answer=null
   room.hand=[];room.lastQuestionAt=0;room.questionCount=0;room.clues=[];room.captureCode=null;room.routeClueOptions=null;room.routeSeekerCheckedIn=false;room.routeRoundDeadline=null
  room.captureCodeExpiresAt=null;room.captureRequest=null;room.score=null;room.result=null;room.voidReason=null;room.lastResult=null;room.sessionComplete=false
 return true
}
const publicView=(room,pid)=>{
 const me=room.players.find(p=>p.id===pid)
 if(!me)return null
 const excluded=[...new Set([...(room.legacyExcluded||[]),...(room.manualExclusions||[]).flatMap(x=>x.stationIds)])]
 const manualExclusions=(room.manualExclusions||[]).map(area=>({coordinates:area.coordinates||[],stationIds:area.stationIds,by:area.by,byId:area.byId,legacy:!!area.legacy}))
 const isTerminal=['complete','void'].includes(room.phase)
 const scoreRows=(room.roster||room.players.map(p=>p.id)).map(playerId=>{const player=room.players.find(p=>p.id===playerId);const scores=room.scores?.[playerId]||[];return {playerId,name:player?.name||'Former player',rounds:scores.length,total:scores.reduce((sum,value)=>sum+value,0),average:scores.length?scores.reduce((sum,value)=>sum+value,0)/scores.length:null}})
  const safeEvents=(room.events||[]).map(e=>({seq:e.seq,type:e.type,at:e.at,by:e.by,...(typeof e.snapshotVersion==='string'?{snapshotVersion:e.snapshotVersion}:{}),...(Array.isArray(e.snapshotRemaining)?{snapshotRemaining:e.snapshotRemaining}:{}),...(Array.isArray(e.snapshotExcluded)?{snapshotExcluded:e.snapshotExcluded}:{}),...(typeof e.answer==='string'?{answer:e.answer}:{}),...(typeof e.family==='string'?{family:e.family}:{}),...(typeof e.candidateCount==='number'?{candidateCount:e.candidateCount}:{}),...(typeof e.yes==='boolean'?{yes:e.yes}:{}),...(typeof e.referenceStation==='string'?{referenceStation:e.referenceStation}:{}),...(typeof e.radiusMeters==='number'?{radiusMeters:e.radiusMeters}:{}),...(typeof e.km==='number'?{km:e.km}:{}),...(typeof e.owner==='string'?{owner:e.owner}:{}),...(typeof e.stations==='string'||Array.isArray(e.stations)?{stations:e.stations}:{}),...(Array.isArray(e.coordinates)?{coordinates:e.coordinates}:{}),...(typeof e.route==='string'?{route:e.route}:{}),...(typeof e.direction==='string'?{direction:e.direction}:{}),...(typeof e.deadline==='number'?{deadline:e.deadline}:{}),...(typeof e.expiresAt==='number'?{expiresAt:e.expiresAt}:{})}))
  const schedule=scheduleForRoom(room,legacySchedule)
  const scheduleCheck=validateSessionSchedule(schedule,(room.roster||room.players).length)
 const bilt=room.bilt
 const routeView=bilt?{
  locked:!!room.target,
  startChecked:room.players.some(player=>!player.departedAt&&player.role==='seeker'&&room.checkins[player.id]===BILT_START),
  choiceDeadline:bilt.choiceDeadline,
  options:me.role==='hider'&&room.phase==='clue_choice'
   ?bilt.options.map(({answer,remaining})=>({answer,remaining})):undefined,
  venue:me.role==='seeker'?bilt.venue:undefined,
  mission:room.clues.length===2?'unlocked':bilt.arrived?'arrived':bilt.opened?'started':'available',
  checkout:me.role==='seeker'?bilt.attempt?.status:undefined,
  meetup:me.role==='hider'||room.phase==='endgame'?BILT_MEETUPS[room.target]:undefined,
 }:undefined
 const city=room.city?{
  bonusSeconds:room.city.bonusSeconds,
  startedAt:room.seekingStartedAt,
  endedAt:room.city.endedAt,
  challenge:room.city.challenge,
  wrongGuessBonusSeconds:room.city.wrongGuessBonusSeconds??0,
  explore:me.role==='hider'&&room.phase==='seeking',
 }:undefined
 const viewStations=bilt?publicStations.filter(station=>BILT_BOARD.includes(station.id)):publicStations
   return {code:room.code,city,bilt:routeView,practice:!!room.practice,phase:room.phase,paused:!!room.pausedAt,pausedPhase:room.pausedPhase||null,pauseReason:room.pauseReason||null,pauseExpiresAt:room.pauseExpiresAt||null,pauseBudgetRemaining:Math.max(0,PAUSE_BUDGET_MS-(room.pauseUsedMs||0)),sessionEnded:!!room.sessionEnded,mode:city?'Citywide subway hunt':bilt?'Bilt subway hunt':room.mode==='route'?'route rehearsal · physical locations not vetted':'virtual demo · official station complexes',route:room.mode==='route'?{startStation:ROUTE_START_ID,candidateIds:[...ROUTE_CANDIDATE_IDS],meetupNotice:room.phase==='endgame'||isTerminal?ROUTE_MEETUP_NOTICE:undefined}:undefined,dataset,players:room.players.map(p=>({id:p.id,name:p.name,role:p.role,host:p.id===room.host,connected:!p.departedAt&&clock()-(p.lastSeenAt||0)<10000,departed:!!p.departedAt})),me:{id:me.id,name:me.name,role:me.role,isHost:pid===room.host},stations:viewStations,remaining:room.remaining,excluded,manualExclusions,events:safeEvents,clues:(room.clues||[]).map(e=>safeEvents.find(x=>x.seq===e.seq)||{seq:e.seq,type:e.type,by:e.by,answer:e.answer,family:e.family,candidateCount:e.candidateCount}),clueOptions:me.role==='hider'&&room.mode==='route'&&room.phase==='clue_choice'?room.routeClueOptions:undefined,questionCount:room.questionCount||0,seq:room.seq,deadline:room.deadline,guesses:room.guesses,lockUntil:room.lockUntil,radarBlockedUntil:room.radarBlockedUntil,questionCooldownUntil:(room.lastQuestionAt||0)+QUESTION_COOLDOWN_MS,checkins:bilt?{[pid]:room.checkins[pid]}:room.checkins,answer:room.answer,hand:me.role==='hider'?room.hand:undefined,target:(me.role==='hider'||room.phase==='endgame'||isTerminal)&&room.target?room.target:undefined,captureCode:me.role==='hider'&&room.phase==='endgame'?room.captureCode:undefined,captureCodeExpiresAt:room.captureCodeExpiresAt,captureRequest:room.captureRequest?{by:room.captureRequest.by,expiresAt:room.captureRequest.expiresAt}:null,score:room.score,result:room.result,voidReason:room.voidReason,roundNumber:room.roundIndex===undefined?1:room.roundIndex+1,nextHiderId:room.hiderOrder?.[room.roundIndex+1]||null,roundsPlanned:room.plannedTurns||room.roster?.length||room.players.length,roundsCompleted:room.roundsCompleted||0,sessionComplete:!!room.sessionComplete,roundHistory:room.roundHistory||[],standings:room.practice?[]:scoreRows,resultSummary:isTerminal?room.lastResult||null:undefined,hiderId:room.activeHiderId,schedule,maximumDurationMs:scheduleCheck.maximumDurationMs,transitionReadyAt:isTerminal&&room.lastResult?Date.parse(room.lastResult.completedAt)+schedule.transitionBufferMs:null}
}
// Spectators are deliberately not passed through publicView: that view contains
// player-only fields whose privacy depends on role. Keep this projection allowlisted.
const spectatorView=room=>({
 code:room.code,phase:room.phase,mode:'virtual demo · official station complexes',dataset,
 stations:publicStations,
 candidates:(room.remaining||[]).length,deadline:room.deadline,
 clues:(room.clues||[]).map(clue=>({seq:clue.seq,type:clue.type,at:clue.at,by:clue.by,answer:clue.answer,family:clue.family,candidateCount:clue.candidateCount})),
 results:['complete','void'].includes(room.phase)?{outcome:room.result,score:room.score,voidReason:room.voidReason,target:room.target,completedAt:room.lastResult?.completedAt}:undefined
})
function recoverHost(room,now=clock()){
 if(room.players.some(p=>p.id===room.host&&!p.departedAt&&now-(p.lastSeenAt||0)<10000))return false
 const candidate=(room.roster||room.players.map(p=>p.id)).map(id=>room.players.find(p=>p.id===id)).find(p=>p&&!p.departedAt&&now-(p.lastSeenAt||0)<10000)
 if(!candidate)return false
 room.host=candidate.id
 room.seq++;room.events.push({seq:room.seq,type:'HOST_TRANSFERRED',at:new Date(now).toISOString(),by:'System',owner:candidate.name})
 return true
}
 function publishRouteClue(room,option,by,at){
  room.remaining=[...option.candidateIds]
  room.answer=`${option.text}.`
  room.phase='seeking'
  room.deadline=room.routeRoundDeadline||at+ROUTE_SEEKING_MS
  room.routeClueOptions=null
  const clue={seq:++room.seq,type:'ROUTE_CLUE',at:new Date(at).toISOString(),by,answer:room.answer,family:option.family,candidateCount:room.remaining.length,referenceStation:option.referenceStation,direction:option.direction,...(option.route?{route:option.route}:{})}
  room.events.push(clue);room.clues.push(clue)
 }
 function advanceDeadlines(room,now=clock()){
   const emit=(type,extra={})=>{room.seq++;room.events.push({seq:room.seq,type,at:new Date(now).toISOString(),by:'System',...extra})}
 if(room.pausedAt&&room.pauseExpiresAt<=now){room.pausedAt=null;room.pausedPhase=null;room.deadline=null;room.pauseExpiresAt=null;room.phase='void';room.result='void';room.score=null;room.sessionEnded=true;room.voidReason='Session abandoned while paused; round is unranked';emit('SESSION_ABANDONED',{reason:room.voidReason});return true}
   if(room.mode==='route'&&room.phase==='clue_choice'&&room.deadline<=now&&room.routeClueOptions?.length){publishRouteClue(room,room.routeClueOptions[0],'System',now);return true}
  if(room.phase==='hiding'&&room.mode!=='route'&&room.deadline!==null&&room.deadline<=now){finalizeRound(room,'forfeit',0,now,'Hider failed to lock a station before the deadline');emit('HIDER_FORFEIT',{score:0});return true}
 if(room.bilt&&room.phase==='clue_choice'&&room.bilt.choiceDeadline<=now&&room.deadline>now){
  const [choice]=room.bilt.options
  room.bilt.second=choice.second;room.phase='seeking'
  publishBiltClue(room,choice,'System',now,dataset.version)
  return true
 }
  if((room.phase==='seeking'||(room.bilt&&room.phase==='clue_choice'))&&room.deadline!==null&&room.deadline<=now){finalizeRound(room,'survived',(room.bilt?BILT_ROUND_MS:room.mode==='route'?ROUTE_SEEKING_MS:scheduleForRoom(room,legacySchedule).seekingCapMs)/1000,now);emit('ROUND_CAP_REACHED',{score:room.score});return true}
 if(room.phase==='endgame'&&room.deadline!==null&&room.deadline<=now){finalizeRound(room,'void',null,now,'Endgame unresolved at round deadline');emit('ROUND_VOID',{reason:room.voidReason});return true}
 if(room.phase==='endgame'&&room.captureRequest&&room.captureRequest.expiresAt<=now){room.captureRequest=null;room.captureCode=String(randomInt(100000,999999));room.captureCodeExpiresAt=now+CAPTURE_CODE_MS;room.captureAttempts=0;emit('CAPTURE_REQUEST_EXPIRED',{captureCodeExpiresAt:room.captureCodeExpiresAt});return true}
 if(room.phase==='endgame'&&!room.captureRequest&&room.captureCodeExpiresAt&&room.captureCodeExpiresAt<=now){room.captureCode=String(randomInt(100000,999999));room.captureCodeExpiresAt=now+CAPTURE_CODE_MS;room.captureAttempts=0;emit('CAPTURE_CODE_ROTATED',{captureCodeExpiresAt:room.captureCodeExpiresAt});return true}
 return false
}

const handleNode = async (req,res)=>{
  if(req.method==='OPTIONS'){res.writeHead(204,{'access-control-allow-origin':'*','access-control-allow-headers':'content-type,x-player-id,x-session-token','access-control-allow-methods':'GET,POST,OPTIONS'});return res.end()}
  let body={}
  if(req.method==='POST'){
   try {
    body=await new Promise((ok,bad)=>{
     let size=0,chunks=[],tooLarge=false
     req.on('data',chunk=>{size+=chunk.length;if(size>MAX_BODY_BYTES){tooLarge=true;chunks=[];return}if(!tooLarge)chunks.push(chunk)})
     req.on('end',()=>{if(tooLarge){bad(new Error('too-large'));return}try{ok(JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'))}catch{bad(new Error('invalid-json'))}})
     req.on('error',bad)
    })
   }catch(error){if(error.message==='too-large')return json(res,413,{error:`Request body exceeds ${MAX_BODY_BYTES} bytes`});return json(res,400,{error:'Invalid JSON'})}
   if(!body||typeof body!=='object'||Array.isArray(body))return json(res,400,{error:'Request body must be a JSON object'})
  }
 const url=new URL(req.url,'http://localhost')
  if(url.pathname==='/api/health')return json(res,200,{ok:true,rooms:Object.keys(rooms).length})
  const spectatorInviteMatch=url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/spectator-invite$/)
  if(spectatorInviteMatch&&req.method==='POST'){
   const room=rooms[spectatorInviteMatch[1]],session=sessionFromRequest(req)
   if(!room||!session||room.host!==session.id||!room.players.some(p=>p.id===session.id&&!p.departedAt))return json(res,403,{error:'Active room host required'})
   room.spectatorInvites=room.spectatorInvites||[]
   const token=randomBytes(32).toString('base64url')
   room.spectatorInvites.push(createHash('sha256').update(token).digest('hex'))
   await persist()
   return json(res,201,{invite:`${room.code}.${token}`})
  }
  const spectatorMatch=url.pathname.match(/^\/api\/spectators\/([A-Z0-9]+)\.([A-Za-z0-9_-]+)$/)
  if(spectatorMatch&&req.method==='GET'){
   const room=rooms[spectatorMatch[1]],hash=createHash('sha256').update(spectatorMatch[2]).digest('hex')
   if(!room||!(room.spectatorInvites||[]).includes(hash))return json(res,403,{error:'Valid spectator invitation required'})
   const changed=advanceDeadlines(room)
   if(changed)await persist()
   return json(res,200,{role:'spectator',readOnly:true,state:spectatorView(room)})
  }
  if(spectatorMatch&&req.method==='POST')return json(res,403,{error:'Spectators are read-only'})
 if(url.pathname==='/api/session'&&req.method==='POST'){
  let session=sessionFromRequest(req)
  if(!session&&typeof body.playerId==='string'&&Object.values(rooms).some(room=>room?.players?.some(player=>player.id===body.playerId))){
   session=newSession(body.name||Object.values(rooms).flatMap(room=>room?.players||[]).find(player=>player.id===body.playerId)?.name,body.playerId)
  }
  session=session||newSession(body.name)
  await persist()
   const memberships=Object.values(rooms).filter(room=>!room?.practice&&room?.players?.some(player=>player.id===session.id&&!player.departedAt)).map(room=>({code:room.code,phase:room.phase,role:room.players.find(player=>player.id===session.id)?.role,host:room.host===session.id,updatedAt:room.updatedAt||room.createdAt||null}))
  return json(res,200,{session:{id:session.id,name:session.name,token:session.token},rooms:memberships})
 }
  if(url.pathname==='/api/home/rooms'&&req.method==='GET'){
  const session=sessionFromRequest(req);if(!session)return json(res,401,{error:'Create or restore a guest session first'})
   return json(res,200,{rooms:Object.values(rooms).filter(room=>!room?.practice&&room?.players?.some(player=>player.id===session.id&&!player.departedAt)).map(room=>({code:room.code,phase:room.phase,role:room.players.find(player=>player.id===session.id)?.role,host:room.host===session.id,updatedAt:room.updatedAt||room.createdAt||null}))})
 }
  if(url.pathname==='/api/practice'&&req.method==='POST'){
   const session=sessionFromRequest(req);if(!session)return json(res,401,{error:'Create or restore a guest session first'})
   const code=randomBytes(4).toString('hex').slice(0,6).toUpperCase(),target=stations.find(s=>(s.displayName||s.name).includes('Grand Central'))||stations[0],botId=`practice-${randomUUID()}`
   const room={code,practice:true,host:session.id,phase:'seeking',players:[{id:session.id,name:session.name,role:'seeker',lastSeenAt:clock()},{id:botId,name:'Simulated opponent',role:'hider',lastSeenAt:clock()}],target:target.id,activeHiderId:botId,roster:[session.id,botId],hiderOrder:[botId,session.id],roundIndex:0,roundsCompleted:0,roundHistory:[],scores:{},sessionComplete:false,remaining:stations.map(s=>s.id),manualExclusions:[],legacyExcluded:[],events:[],clues:[],questionCount:0,seq:0,commands:{},guesses:3,lockUntil:0,radarBlockedUntil:0,checkins:{},deadline:clock()+ROUND_CAP_MS,answer:null,hand:[],score:null,captureCode:null,captureCodeExpiresAt:null,captureRequest:null,voidReason:null,lastQuestionAt:0,practiceTarget:target.id}
   rooms[code]=room;await persist();return json(res,201,{code,state:publicView(room,session.id),scenario:{target:target.id,reference:stations.find(s=>(s.displayName||s.name).includes('Times Sq'))?.id||stations[0].id}})
  }
  if(url.pathname==='/api/practice/capture'&&req.method==='POST'){
   const session=sessionFromRequest(req),room=rooms[String(body.code||'').toUpperCase()]
   if(!session||!room?.practice||!room.players.some(p=>p.id===session.id))return json(res,403,{error:'Practice membership required'})
   if(room.phase!=='endgame'||room.target!==room.practiceTarget)return json(res,409,{error:'Scripted capture is not valid in this phase'})
   // The scripted hider follows the same endgame request/confirmation preconditions as capture commands.
   const now=clock();room.captureRequest={by:room.players.find(p=>p.role==='seeker').id,requestedAt:now,expiresAt:Math.min(now+CAPTURE_REQUEST_MS,room.deadline)}
   const score=Math.min(ROUND_CAP_MS/1000,Math.max(0,Math.floor((now-(room.seekingStartedAt||now))/1000)))
   finalizeRound(room,'captured',score,now);room.scores={};room.roundHistory=[];room.roundsCompleted=0;room.sessionComplete=false
   room.seq++;room.events.push({seq:room.seq,type:'CAPTURE_CONFIRMED',at:new Date(now).toISOString(),by:'Simulated opponent',score})
   await persist();return json(res,200,{state:publicView(room,session.id)})
  }
 if(url.pathname==='/api/rooms'&&req.method==='POST'){
  const session=sessionFor(req,body.name),playerId=session.id,code=randomBytes(4).toString('hex').slice(0,6).toUpperCase()
  rooms[code]={code,phase:'lobby',players:[{id:playerId,name:session.name,role:'seeker',lastSeenAt:clock()}],target:null,remaining:stations.map(s=>s.id),manualExclusions:[],events:[],clues:[],questionCount:0,seq:0,commands:{},guesses:3,lockUntil:0,radarBlockedUntil:0,checkins:{},deadline:null,answer:null,hand:[],score:null,captureCode:null,captureCodeExpiresAt:null,captureRequest:null,voidReason:null,lastQuestionAt:0,createdAt:new Date(clock()).toISOString(),updatedAt:new Date(clock()).toISOString(),roundsCompleted:0,roundHistory:[],scores:{},sessionComplete:false}
  rooms[code].host=playerId;rooms[code].roster=[playerId];rooms[code].hiderOrder=[playerId];rooms[code].activeHiderId=playerId
  if(body.route==='city'){rooms[code].city={bonusSeconds:0};rooms[code].plannedTurns=1}
  if(body.route==='bilt'){
   rooms[code].bilt={}
   rooms[code].remaining=[...BILT_BOARD]
   rooms[code].players[0].role='seeker'
   rooms[code].plannedTurns=1
  }
  await persist();return json(res,201,{code,playerId,state:publicView(rooms[code],playerId),session:{id:session.id,name:session.name,token:session.token}})
 }
 const match=url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(join|command|city-explore))?$/)
 if(!match)return json(res,404,{error:'Not found'})
 const [,code,action]=match,room=rooms[code]
 if(!room)return json(res,404,{error:'Room not found'})
  if(action==='join'&&req.method==='POST'){
   const existingSession=sessionFromRequest(req)
   if(existingSession&&room.players.some(player=>player.id===existingSession.id&&!player.departedAt))return json(res,200,{code,playerId:existingSession.id,state:publicView(room,existingSession.id),session:{id:existingSession.id,name:existingSession.name,token:existingSession.token}})
   const clientIp=req.socket.remoteAddress||'unknown',retryRoom=allowJoinByRoom(`${clientIp}:${code}`),retryIp=allowJoinByIp(clientIp)
   if(retryRoom||retryIp){const retry=Math.max(retryRoom,retryIp);res.setHeader('retry-after',String(retry));return json(res,429,{error:`Too many join attempts. Try again in ${retry} seconds.`})}
   if(room.phase!=='lobby')return json(res,409,{error:'Round already started'})
   if(room.players.filter(player=>!player.departedAt).length>=(room.bilt||room.city?2:4))return json(res,409,{error:room.bilt||room.city?'Room full (2 player maximum)':'Room full (4 player maximum)'})
  const session=sessionFor(req,body.name),playerId=session.id
  if(room.players.some(player=>player.id===playerId&&!player.departedAt))return json(res,200,{code,playerId,state:publicView(room,playerId),session:{id:session.id,name:session.name,token:session.token}})
  if(room.players.some(player=>player.id===playerId&&player.departedAt))return json(res,410,{error:'You have left this room'})
  room.players.push({id:playerId,name:session.name,role:room.bilt?(room.players.some(player=>!player.departedAt&&player.role==='seeker')?'hider':'seeker'):(room.players.some(player=>player.role==='hider')?'seeker':'hider'),lastSeenAt:clock()})
  room.roster=room.players.map(player=>player.id);room.hiderOrder=[...room.roster]
  room.updatedAt=new Date(clock()).toISOString()
  await persist();return json(res,201,{code,playerId,state:publicView(room,playerId),session:{id:session.id,name:session.name,token:session.token}})
 }
 const pid=req.headers['x-player-id']
 if(room.city&&!verifiedUser){
  const token=req.headers['x-session-token']
  if(typeof token!=='string'||!sessions[createHash('sha256').update(token).digest('hex')])return json(res,403,{error:'Guest session required'})
 }
 const auth=sessionFromRequest(req)
 const memberId=auth?.id||pid
 if(!memberId||!room.players.some(p=>p.id===memberId))return json(res,403,{error:'Room membership required'})
  const member=room.players.find(p=>p.id===memberId);if(member.departedAt)return json(res,410,{error:'You have left this room'})
  if(action==='city-explore'){
   if(req.method!=='GET'||!room.city||member.role!=='hider'||room.phase!=='seeking'||!room.target)return json(res,403,{error:'Explore nearby is available to the hider during the hunt'})
   try{return json(res,200,{places:await exploreCityStation(stationFor(room.target),config.STRING_API_KEY)})}
   catch{return json(res,503,{error:'String discovery is unavailable right now'})}
  }
  member.lastSeenAt=clock();room.updatedAt=new Date(clock()).toISOString()
  const hostChanged=recoverHost(room)
  const changed=advanceDeadlines(room)
  if(changed||hostChanged)await persist()
  if(action==='command'&&req.method==='POST'){
   const invalidCommand=validateCommandBody(body)
   if(invalidCommand)return json(res,400,{error:invalidCommand})
   const {id,type,payload={}}=body
  const pid=memberId
  const commandKey=`${pid}:${trustedBilt?'bilt:':''}${id}`
   if(room.commands[commandKey])return json(res,200,{...room.commands[commandKey],duplicate:true,state:publicView(room,memberId)})
  const player=room.players.find(p=>p.id===pid),now=clock()
   if(room.pausedAt&& !['resume','end-session','leave'].includes(type))return json(res,409,{error:`Session paused: ${room.pauseReason}`,seq:room.seq,state:publicView(room,memberId)})
   if(room.sessionEnded&&type!=='leave'&&!(trustedBilt&&type==='bilt-checkout'))return json(res,409,{error:'Session has ended',seq:room.seq,state:publicView(room,memberId)})
  const fail=(message)=>json(res,409,{error:message,seq:room.seq})
   const event=(eventType,extra={})=>{room.seq++;const e={seq:room.seq,type:eventType,at:new Date(clock()).toISOString(),by:player.name,...extra,snapshotVersion:dataset.version,snapshotRemaining:[...(room.remaining||[])],snapshotExcluded:[...new Set([...(room.legacyExcluded||[]),...(room.manualExclusions||[]).flatMap(area=>area.stationIds)])]};room.events.push(e);if(room.events.length>200)room.events.shift();return e}
   const bilt=room.bilt
   const city=room.city
   if(city&&['pause','resume','configure-schedule','configure-route','next-round','rematch'].includes(type))return fail('This action is unavailable in a citywide hunt')
   if(city?.challenge&&['radar','direction','transit','guess'].includes(type))return fail('Complete the active curse before asking or guessing')
   const activeSeeker=bilt&&player.role==='seeker'&&room.phase==='seeking'&&now<room.deadline
   if(bilt&&['pause','resume','configure-schedule','configure-route','radar','direction','transit','lasso','undo','play-card','next-round','rematch'].includes(type))return fail('This action is unavailable on the Bilt route')
   if(type==='city-pair'){
    if(!city||player.role!=='seeker'||room.phase!=='seeking'||city.challenge?.kind!=='photo'||!/^[a-f0-9]{64}$/.test(payload.hash||''))return fail('An active photo challenge is required')
    city.pair={hash:payload.hash,seeker:pid,challengeId:city.challenge.id,expiresAt:now+5*60_000}
    event('MISSION_PAIRING')
   }else if(type==='city-venue'){
    const pair=city?.pair
    if(!trustedBilt||player.role!=='seeker'||room.phase!=='seeking'||!pair||pair.seeker!==pid||pair.expiresAt<=now||pair.challengeId!==city.challenge?.id||pair.hash!==pairHash(payload.pair||'')||!payload.venue?.trim())return fail('Invalid or expired pairing code')
    city.challenge.venue=payload.venue.trim()
    delete city.pair
    event('MISSION_VENUE_READY')
   }else if(type==='city-backtrack'){
    if(!city||room.phase!=='seeking'||player.role!=='seeker'||city.challenge?.kind!=='backtrack'||city.challenge.id!==payload.challengeId)return fail('No matching backtrack curse is active')
    delete city.challenge
    event('CHALLENGE_COMPLETED')
   }else if(type==='city-photo'||type==='city-skip-photo'){
    if(!city||room.phase!=='seeking'||player.role!=='seeker'||city.challenge?.kind!=='photo'||city.challenge.id!==payload.challengeId)return fail('No matching photo challenge is active')
    if(type==='city-photo'&&!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(payload.photo||''))return fail('Choose a valid photo')
    delete city.pair
    delete city.challenge
    event(type==='city-photo'?'CHALLENGE_COMPLETED':'CHALLENGE_SKIPPED')
   }else if(type==='play-card'&&city){
    const card=CITY_CARDS.find(item=>item.id===payload.card)
    if(!card||player.role!=='hider'||room.phase!=='seeking'||!room.hand.includes(card.id))return fail('Card not in your hand')
    if(card.id!=='bonus'&&city.challenge)return fail('A curse is already active')
    room.hand.splice(room.hand.indexOf(card.id),1)
    if(card.id==='bonus')city.bonusSeconds+=60
    else if(card.id==='backtrack')city.challenge={id,kind:'backtrack',card:card.id}
    else city.challenge={id,kind:'photo',card:card.id}
    event('CURSE_PLAYED')
   }else if(type==='bilt-prepare'){
    if(!bilt||room.phase!=='lobby')return fail('The route has already started')
    if(player.role==='hider'){
     if(room.target&&room.target!==payload.station)return fail('Your hiding station is already locked')
     if(!room.target){
      const options=biltClueOptions(stations,payload.station)
      if(options.length!==2)return fail('Choose a hiding station on this route')
      room.target=payload.station;bilt.options=options;room.activeHiderId=pid
      event('HIDER_LOCKED')
     }
    }else{
     if(payload.station!==BILT_START)return fail('Check in at Union Square')
     room.checkins[pid]=BILT_START;event('CHECK_IN')
    }
   }else if(type==='start'&&bilt){
    const seeker=room.players.find(p=>p.role==='seeker'&&!p.departedAt)
    if(pid!==room.host||room.phase!=='lobby'||!room.players.some(p=>p.id===room.activeHiderId&&!p.departedAt)||!room.target||room.checkins[seeker?.id]!==BILT_START)return fail('Wait for the hider to lock in and the seeker to check in at Union Square')
    room.phase='clue_choice';room.seekingStartedAt=now;room.deadline=now+BILT_ROUND_MS
    bilt.choiceDeadline=now+20_000
    event('ROUND_STARTED',{deadline:room.deadline})
   }else if(type==='bilt-clue'){
    const choice=bilt?.options?.[payload.choice==='second'?1:payload.choice==='first'?0:-1]
    if(!choice||player.role!=='hider'||room.phase!=='clue_choice')return fail('Clue choice is closed')
    room.phase='seeking';bilt.second=choice.second
    publishBiltClue(room,choice,player.name,now,dataset.version)
   }else if(type==='bilt-open'){
    if(!activeSeeker||room.clues.length===2)return fail('The mission is unavailable')
    if(!bilt.opened){bilt.opened=true;event('MISSION_STARTED')}
   }else if(type==='bilt-pair'){
    if(!activeSeeker||!bilt.opened||bilt.arrived||!/^[a-f0-9]{64}$/.test(payload.hash||''))return fail('Open the mission to pair a venue')
    bilt.pair={hash:payload.hash,seeker:pid,expiresAt:now+5*60_000};event('MISSION_PAIRING')
   }else if(type==='bilt-venue'){
    if(!trustedBilt||!activeSeeker||bilt.arrived||bilt.pair?.seeker!==pid||bilt.pair.expiresAt<=now||bilt.pair.hash!==pairHash(payload.pair||'')||!payload.venue?.trim())return fail('Invalid or expired pairing code')
    bilt.venue={name:payload.venue.trim(),location:'Union Square, Manhattan',lookedUpAt:now}
    delete bilt.pair;event('MISSION_VENUE_READY')
   }else if(type==='bilt-arrive'){
    if(!activeSeeker||!bilt.venue||!bilt.opened||bilt.arrived)return fail('Open a paired mission first')
    bilt.arrived=true;delete bilt.pair;event('MISSION_ARRIVAL')
   }else if(type==='bilt-checkout'){
    if(!trustedBilt||!bilt||player.role!=='seeker')return fail('Invalid checkout operation')
    if(payload.status==='reserved'){
     if(!activeSeeker||!bilt.arrived||room.clues.length!==1)return fail('Check in at the mission waypoint first')
     if(!bilt.attempt||['canceled','expired','failed'].includes(bilt.attempt.status)){
      if(bilt.attempt)(bilt.attemptHistory??=[]).push(bilt.attempt)
      bilt.attempt={order:payload.order,seeker:pid,status:'reserved',subtotalCents:100,currency:'USD',integration:payload.integration}
      event('MISSION_CHECKOUT_PENDING')
     }
    }else{
     const attempt=bilt.attempt
     if(!attempt||attempt.order!==payload.order||attempt.seeker!==pid)return fail('Checkout attempt changed')
     if(payload.status==='pending'&&attempt.status==='reserved'){
      Object.assign(attempt,{status:'pending',session:payload.session,launchCode:payload.launchCode,launchExpires:payload.launchExpires})
     }else if(attempt.status==='pending'&&['confirmed','canceled','expired','failed'].includes(payload.status)){
      attempt.status=payload.status
      delete attempt.launchCode
      if(payload.status==='confirmed')attempt.payment=payload.payment
     }
     if(attempt.status==='confirmed'&&activeSeeker&&room.clues.length===1){
      publishBiltClue(room,bilt.second,'Bilt mission',now,dataset.version)
      attempt.status='unlocked'
     }
    }
   }else if(type==='pause'){
    const reason=String(payload.reason||'').trim().slice(0,160)
    if(pid!==room.host)return fail('Only the host can pause the session')
    if(room.pausedAt||!['hiding','seeking','endgame'].includes(room.phase)||!reason)return fail('Pause requires an active round and a reason')
    const budget=PAUSE_BUDGET_MS-(room.pauseUsedMs||0);if(budget<=0)return fail('Pause budget exhausted')
    room.pausedPhase=room.phase;room.phase='paused';room.pausedAt=now;room.pauseReason=reason;room.pauseExpiresAt=now+budget;room.pauseRemainingMs=Math.max(0,room.deadline-now);room.pauseCaptureCodeRemainingMs=room.captureCodeExpiresAt?Math.max(0,room.captureCodeExpiresAt-now):null;room.pauseRequestRemainingMs=room.captureRequest?Math.max(0,room.captureRequest.expiresAt-now):null;room.deadline=null;room.captureCodeExpiresAt=null;if(room.captureRequest)room.captureRequest.expiresAt=null;event('SESSION_PAUSED',{reason,expiresAt:room.pauseExpiresAt})
   }else if(type==='resume'){
    if(pid!==room.host||!room.pausedAt)return fail('Only the host can resume a paused session')
    const used=now-room.pausedAt;room.pauseUsedMs=(room.pauseUsedMs||0)+used;room.phase=room.pausedPhase;room.deadline=now+Math.min(room.pauseRemainingMs||0,Math.max(0,PAUSE_BUDGET_MS-room.pauseUsedMs));if(room.pauseCaptureCodeRemainingMs!==null&&room.pauseCaptureCodeRemainingMs!==undefined)room.captureCodeExpiresAt=now+room.pauseCaptureCodeRemainingMs;if(room.captureRequest&&room.pauseRequestRemainingMs!==null)room.captureRequest.expiresAt=now+room.pauseRequestRemainingMs;room.pausedAt=null;room.pausedPhase=null;room.pauseExpiresAt=null;event('SESSION_RESUMED',{deadline:room.deadline})
   }else if(type==='end-session'){
    if(pid!==room.host)return fail('Only the host can end the session')
    if(!['complete','void','lobby'].includes(room.phase)){finalizeRound(room,'void',null,now,'Session ended by host; round is unranked');event('ROUND_VOID',{reason:room.voidReason})}
    room.sessionEnded=true;room.pausedAt=null;room.pauseExpiresAt=null;room.deadline=null;event('SESSION_ENDED')
   } else if(type==='leave'){
    player.departedAt=now
    if(player.id===room.activeHiderId&&!['complete','void','lobby'].includes(room.phase)){finalizeRound(room,'void',null,now,'Active hider explicitly left the room');event('ROUND_VOID',{reason:room.voidReason})}
    event('PLAYER_LEFT')
    if(pid===room.host){room.host=null;recoverHost(room,now)}
    } else if(type==='configure-schedule'){
    if(pid!==room.host||room.phase!=='lobby')return fail('Only the host can change the schedule in the lobby')
    const roster=room.players.filter(p=>!p.departedAt).map(p=>p.id)
    const checked=validateSessionSchedule({...legacySchedule,...payload},roster.length)
    if(!checked.valid)return fail(checked.error)
     room.schedule={...checked.schedule}
     room.scheduleConfiguredAt=new Date(now).toISOString()
    } else if(type==='configure-route'){
     if(pid!==room.host||room.phase!=='lobby'||!['route','virtual'].includes(payload.mode))return fail('Only the host can choose route or virtual mode in the lobby')
     room.mode=payload.mode
     room.routeMeetupType='virtual-rehearsal'
   } else if(type==='start'){
      if(pid!==room.host||room.phase!=='lobby'||room.players.filter(p=>!p.departedAt).length<2||room.players.some(p=>!p.departedAt&&clock()-(p.lastSeenAt||0)>15000))return fail('Host can start only when all lobby players are present and at least two have joined')
      if((city||room.mode==='route')&&room.players.filter(p=>!p.departedAt).length!==2)return fail('This hunt requires exactly two players')
     room.roster=room.players.filter(p=>!p.departedAt).map(p=>p.id)
     const scheduleCheck=validateSessionSchedule(scheduleForRoom(room,legacySchedule),room.roster.length)
     if(!scheduleCheck.valid)return fail(scheduleCheck.error)
     room.schedule={...scheduleForRoom(room,legacySchedule)}
    const current=room.players.find(p=>p.role==='hider'&&!p.departedAt)?.id||room.roster[0]
    const index=room.roster.indexOf(current)
    const rotation=[...room.roster.slice(index),...room.roster.slice(0,index)]
     room.plannedTurns=city||room.mode==='route'?1:scheduleCheck.plannedTurns
     room.hiderOrder=Array.from({length:room.plannedTurns},(_,turn)=>rotation[turn%rotation.length])
   room.roundIndex=0;room.roundsCompleted=0;room.roundHistory=[];room.scores={};room.sessionComplete=false;room.activeHiderId=current
   for(const p of room.players)p.role=p.id===current?'hider':'seeker'
     room.target=null;room.phase='hiding';room.deadline=room.city||room.mode==='route'?null:now+scheduleForRoom(room,legacySchedule).headStartMs;event('ROUND_STARTED',{deadline:room.deadline})
    } else if(type==='lock'){
     if(player.role!=='hider'||room.phase!=='hiding'||(room.deadline&&now>room.deadline)||!(room.mode==='route'?ROUTE_CANDIDATE_IDS.includes(String(payload.station)):stations.some(s=>s.id===payload.station)))return fail('Invalid or late hide selection')
      if(room.mode==='route'){
       if(!room.routeSeekerCheckedIn)return fail('The seeker must check in at Union Square before the hider locks')
       const options=routeClueOptions(String(payload.station),stations)
       if(options.length<2)return fail('This route station has no pair of valid clues')
       room.target=String(payload.station)
      room.remaining=[...ROUTE_CANDIDATE_IDS];room.routeClueOptions=options;room.phase='clue_choice';room.seekingStartedAt=now;room.routeRoundDeadline=now+ROUTE_SEEKING_MS;room.deadline=Math.min(now+ROUTE_CHOICE_MS,room.routeRoundDeadline)
      event('HIDER_LOCKED');event('CLUE_CHOICE_STARTED',{deadline:room.deadline})
      }else{room.target=String(payload.station);room.phase='seeking';room.seekingStartedAt=now;room.deadline=city?null:now+scheduleForRoom(room,legacySchedule).seekingCapMs;room.remaining=stations.map(s=>s.id);event('HIDER_LOCKED');event('SEEKING_STARTED',{deadline:room.deadline})}
    } else if(type==='choose-clue'){
     if(room.mode!=='route'||player.role!=='hider'||room.phase!=='clue_choice'||now>room.deadline)return fail('Clue choice is not available')
     const option=room.routeClueOptions?.find(item=>item.id===payload.optionId)
     if(!option)return fail('Choose one of the offered clues')
     publishRouteClue(room,option,player.name,now)
    } else if(type==='radar'||type==='direction'||type==='transit'){
     if(room.mode==='route')return fail('The rehearsal uses only the published route clue')
    if(player.role!=='seeker'||room.phase!=='seeking')return fail('Questions are only available to seekers during seeking')
    if(!city&&(room.questionCount||0)>=8)return fail('Question limit reached')
    if(now<room.radarBlockedUntil)return fail('Signal Jam is blocking questions')
    if(!city&&now-room.lastQuestionAt<QUESTION_COOLDOWN_MS)return fail(`Questions are on the shared ${QUESTION_COOLDOWN_MS/1000}-second cooldown`)
    const ref=stations.find(s=>s.id===String(payload.station)),target=stationFor(room.target)
    if(!ref||!target)return fail('Select a valid reference station')
    if(type!=='transit'&&room.checkins[player.id]!==ref.id)return fail('Check in at this reference station before asking Radar or Direction')
    let yes,answer,eventType,details={}
    if(type==='radar'){
     const km=Number(payload.km)
     if(![.5,1,2,5].includes(km))return fail('Choose one of the preset radar ranges')
     const radius=km*1000,distance=distanceMeters(ref,target);yes=distance<=radius
     room.remaining=room.remaining.filter(id=>{const s=stationFor(id),d=distanceMeters(ref,s);return city?(d<=radius)===yes:yes?d<=radius+HIDE_RADIUS_M+0.05:d+HIDE_RADIUS_M>radius-0.05})
     answer=city?(yes?'Yes':'No'):`${yes?'Yes':'No'} — ${distance<1000?`${Math.round(distance)} m`:`${(distance/1000).toFixed(1)} km`} from ${ref.displayName||ref.name||ref.display_name||ref.stop_name}.`
     eventType='RADAR';details={radiusMeters:radius,km}
    }else if(type==='direction'){
     const direction=String(payload.direction||'')
     if(!['north','south','east','west'].includes(direction))return fail('Choose north, south, east, or west')
     const delta=direction==='north'?target.lat-ref.lat:direction==='south'?ref.lat-target.lat:direction==='east'?target.lon-ref.lon:ref.lon-target.lon
     yes=delta>0
     const latRadius=(HIDE_RADIUS_M+2)/111320
     room.remaining=room.remaining.filter(id=>{const s=stationFor(id),lonRadius=(HIDE_RADIUS_M+2)/(111320*Math.cos((s.lat+latRadius)*Math.PI/180));if(direction==='north')return yes?s.lat+latRadius>=ref.lat:s.lat-latRadius<=ref.lat;if(direction==='south')return yes?s.lat-latRadius<=ref.lat:s.lat+latRadius>=ref.lat;if(direction==='east')return yes?s.lon+lonRadius>=ref.lon:s.lon-lonRadius<=ref.lon;return yes?s.lon-lonRadius<=ref.lon:s.lon+lonRadius>=ref.lon})
     answer=`${yes?'Yes':'No'} — the hider is ${yes?'to the ':'not to the '}${direction} of ${ref.displayName||ref.name||ref.display_name||ref.stop_name}. The server treats an exact boundary as No.`
     eventType='DIRECTION';details={direction}
    }else{
     const route=String(payload.route||'')
     if(!/^[A-Z0-9]{1,2}$/.test(route)||!new Set(stations.flatMap(s=>s.services)).has(route))return fail('Choose a valid MTA service')
     yes=target.services.includes(route);room.remaining=room.remaining.filter(id=>stationFor(id).services.includes(route)===yes)
     answer=city?`${yes?'Yes':'No'} — the hiding station ${yes?'serves':'does not serve'} ${route}.`:`${yes?'Yes':'No'} — ${target.display_name||target.stop_name} ${yes?'serves':'does not serve'} ${route}.`
     eventType='TRANSIT';details={route}
    }
    room.answer=answer;room.lastQuestionAt=now
    if(!city&&room.hand.length<3)room.hand.push('Signal Jam')
    const clue=event(eventType,{family:type,referenceStation:ref.id,answer,yes,candidateCount:room.remaining.length,...details})
    room.clues=room.clues||[];room.clues.push(clue);room.questionCount=(room.questionCount||0)+1
    if(city&&room.questionCount%3===0&&room.hand.length<3){
     room.hand.push(CITY_CARDS[(room.questionCount/3-1)%CITY_CARDS.length].id)
     event('CURSE_EARNED')
    }
   } else if(type==='lasso'){
    if(player.role!=='seeker'||room.phase!=='seeking')return fail('Area deductions are only available to seekers during seeking')
    const coordinates=validateLasso(payload.coordinates)
    if(!coordinates)return fail('Draw a valid, non-self-intersecting polygon inside the NYC station area (at least three vertices)')
    const stationIds=stations.filter(s=>pointInPolygon(s.lon,s.lat,coordinates)).map(s=>s.id)
    room.manualExclusions=room.manualExclusions||[]
    const alreadyExcluded=new Set(room.manualExclusions.flatMap(area=>area.stationIds))
    room.manualExclusions.push({coordinates,stationIds,by:player.name,byId:pid})
    event('LASSO',{coordinates,stations:stationIds,candidateCount:stationIds.filter(id=>room.remaining.includes(id)&&!alreadyExcluded.has(id)).length})
   } else if(type==='undo'){
    if(player.role!=='seeker')return fail('Only seekers can undo their own area deductions')
    let ownIndex=-1
    for(let i=room.manualExclusions.length-1;i>=0;i--)if(room.manualExclusions[i].byId===pid){ownIndex=i;break}
    if(ownIndex<0)return fail('You have no area deduction of your own to undo')
    const [undone]=room.manualExclusions.splice(ownIndex,1);event('UNDO',{stations:undone.stationIds,owner:player.name})
   } else if(type==='checkin'){
    if(room.mode==='route'&&player.role==='seeker'&&room.phase==='hiding'&&String(payload.station)===ROUTE_START_ID){room.checkins[pid]=ROUTE_START_ID;room.routeSeekerCheckedIn=true;event('CHECK_IN',{station:ROUTE_START_ID});}
     else if(player.role==='seeker'&&room.phase==='seeking'&&(bilt?room.remaining.includes(payload.station):room.mode==='route'?ROUTE_CANDIDATE_IDS.includes(payload.station):stations.some(s=>s.id===payload.station))){
     room.checkins[pid]=String(payload.station);event('CHECK_IN',{station:payload.station})
    }
    else return fail('Invalid check-in')
  } else if(type==='guess'){
   if(player.role!=='seeker'||room.phase!=='seeking'||(bilt&&!room.remaining.includes(payload.station))||!room.checkins[pid]||room.checkins[pid]!==payload.station||(!city&&(room.guesses<=0||now<room.lockUntil)))return fail('Check in at that station first; guess may be locked')
    if(!city)room.guesses--
    room.guessesByPlayer??={};room.guessesByPlayer[pid]=(room.guessesByPlayer[pid]||0)+1
     if(payload.station===room.target){if(city)city.endedAt=now;if(bilt)room.deadline=Math.min(room.deadline,now+300_000);room.phase='endgame';room.captureCode=String(randomInt(100000,999999));room.captureCodeExpiresAt=now+CAPTURE_CODE_MS;room.captureRequest=null;room.captureAttempts=0;event('ENDGAME_STARTED',{captureCodeExpiresAt:room.captureCodeExpiresAt})}else{
      if(city){
       city.wrongGuessBonusSeconds=(city.wrongGuessBonusSeconds??0)+300
       event('WRONG_GUESS',{score:300})
      }else{
       room.lockUntil=now+GUESS_LOCK_MS;event('WRONG_GUESS',{guesses:room.guesses,lockUntil:room.lockUntil})
      }
      if(!city&&(bilt||room.mode==='route')&&room.guesses===0){
       const elapsed=Math.floor((now-room.seekingStartedAt)/1000)
       const score=Math.min((bilt?BILT_ROUND_MS:ROUTE_SEEKING_MS)/1000,elapsed)
       finalizeRound(room,'survived',score,now,'The seekers used all three guesses')
       event('GUESSES_EXHAUSTED',{score})
      }
     }
  } else if(type==='play-card'){
   if(player.role!=='hider'||room.phase!=='seeking'||!room.hand.includes(payload.card))return fail('Card not in your hand')
    room.hand.splice(room.hand.indexOf(payload.card),1);room.radarBlockedUntil=now+SIGNAL_JAM_MS;event('CARD_PLAYED',{card:payload.card,radarBlockedUntil:room.radarBlockedUntil})
  } else if(type==='capture'){
   if(room.phase!=='endgame')return fail('Not in endgame')
    if(room.deadline!==null&&now>room.deadline){finalizeRound(room,'void',null,now,'Capture unresolved at round deadline');event('ROUND_VOID',{reason:room.voidReason})}
   else if(payload.action==='request'&&player.role==='seeker'){
    const input=String(payload.code||''),actual=String(room.captureCode||'')
    if(now>room.captureCodeExpiresAt||input.length!==actual.length||!timingSafeEqual(Buffer.from(input),Buffer.from(actual))){
     room.captureAttempts=(room.captureAttempts||0)+1
     if(room.captureAttempts>=5){room.captureCode=String(randomInt(100000,999999));room.captureCodeExpiresAt=now+CAPTURE_CODE_MS;room.captureAttempts=0;event('CAPTURE_CODE_ROTATED',{captureCodeExpiresAt:room.captureCodeExpiresAt})}
      await persist();return fail('Capture code is incorrect or expired')
    }
     room.captureRequest={by:pid,requestedAt:now,expiresAt:Math.min(now+(room.mode==='route'?ROUTE_MEETUP_MS:CAPTURE_REQUEST_MS),room.deadline??Infinity)};event('CAPTURE_REQUESTED',{expiresAt:room.captureRequest.expiresAt})
   } else if(payload.action==='confirm'&&player.role==='hider'&&room.captureRequest&&now<=room.captureRequest.expiresAt){
       const score=city?Math.floor((city.endedAt-room.seekingStartedAt)/1000)+city.bonusSeconds+(city.wrongGuessBonusSeconds??0):Math.min((bilt?BILT_ROUND_MS:room.mode==='route'?ROUTE_SEEKING_MS:scheduleForRoom(room,legacySchedule).seekingCapMs)/1000,Math.max(0,Math.floor((now-room.seekingStartedAt)/1000)))
     finalizeRound(room,'captured',score,now);event('CAPTURE_CONFIRMED',{score})
   } else if(payload.action==='dispute'&&player.role==='hider'&&room.captureRequest){
     finalizeRound(room,'void',null,now,'Capture disputed by hider');event('ROUND_VOID',{reason:room.voidReason})
    } else return fail('No live capture request or role not permitted')
   } else if(type==='next-round'){
   if(pid!==room.host||!['complete','void'].includes(room.phase))return fail('Only the host can start the next round after a result')
    if(room.sessionComplete)return fail('All players have completed their hider turn')
    if(room.lastResult&&now<Date.parse(room.lastResult.completedAt)+scheduleForRoom(room,legacySchedule).transitionBufferMs)return fail('Transition buffer has not elapsed; this is separate from remaining seeking time')
    if(room.players.some(p=>!p.departedAt&&clock()-(p.lastSeenAt||0)>15000))return fail('Wait until all players are present before continuing')
   if(!resetForNextRound(room,now))return fail('All rounds are complete')
    event('ROUND_STARTED',{round:room.roundIndex+1,hider:room.activeHiderId,deadline:room.deadline})
   } else if(type==='rematch'){
    if(pid!==room.host||!room.sessionComplete||!['complete','void'].includes(room.phase))return fail('Only the host can start a rematch after the rotation is complete')
    room.roundIndex=0;room.phase='void';room.roundsCompleted=0;room.roundHistory=[];room.scores={};room.sessionComplete=false
    room.hiderOrder=[...(room.hiderOrder||room.roster||room.players.map(p=>p.id))]
    room.activeHiderId=room.hiderOrder[0]
    if(!resetForNextRound(room,now))return fail('Could not start rematch')
    event('REMATCH_STARTED',{round:1,hider:room.activeHiderId,deadline:room.deadline})
  } else return json(res,400,{error:'Unknown command'})
  const result={seq:room.seq};room.commands[commandKey]=result;room.updatedAt=new Date(clock()).toISOString();await persist();return json(res,200,{...result,state:publicView(room,pid)})
 }
  if(req.method==='GET')return json(res,200,{state:publicView(room,memberId)})
 return json(res,404,{error:'Not found'})
}
  async function handleWeb(request) {
    const raw = await request.text()
    const requestHeaders = Object.fromEntries(request.headers.entries())
    const req = {
      method: request.method,
      url: new URL(request.url).pathname + new URL(request.url).search,
      headers: requestHeaders,
      socket: { remoteAddress },
      on(event, callback) {
        if (event === 'data' && raw) callback(Buffer.from(raw))
        if (event === 'end') callback()
        return this
      },
    }
    let status = 200
    const headers = {}
    let responseBody = ''
    const res = {
      writeHead(code, values = {}) { status = code; Object.assign(headers, values); return this },
      setHeader(name, value) { headers[name.toLowerCase()] = value; return this },
      end(value = '') { responseBody = String(value); return this },
    }
    await handleNode(req, res)
    return new Response(responseBody, { status, headers })
  }
  return { handleNode, handleWeb, rooms, sessions }
}
