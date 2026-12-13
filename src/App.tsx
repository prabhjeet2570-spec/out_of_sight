import CityHunt, { type CityState } from './CityHunt'
import BiltRoute, { type BiltRouteState } from './BiltRoute'
import RoundLeaderboard from './RoundLeaderboard'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, MapPin, Radio, RotateCcw, Shield, Users, ZoomIn } from 'lucide-react'
import GameMap from './GameMap'
import GuestHome from './GuestHome'
import Replay from './Replay'
import { RouteHostModePicker, RouteHiderClueChoice, RouteSeekerCluePanel } from './RouteRehearsal'
import type { RouteCluePreview, RouteMode } from './RouteRehearsal'
import type { MapClue, MapStation, ManualArea } from './GameMap'
import type { LatLngTuple } from 'leaflet'
import { pointInPolygon } from '../shared/polygon.mjs'
import { apiRequest, ensureHostedAuth, hostedMode, subscribeRoom } from './api'

type Event={seq:number;type:string;by:string;answer?:string;family?:string;referenceStation?:string;radiusMeters?:number;direction?:string;route?:string;yes?:boolean;candidateCount?:number;stations?:string[];snapshotVersion?:string;snapshotRemaining?:string[];snapshotExcluded?:string[]}
type Player={id:string;name:string;role:string;host:boolean;connected:boolean;departed?:boolean}
type Schedule={roundsPerPlayer:number;headStartMs:number;seekingCapMs:number;transitionBufferMs:number;durationCeilingMs:number}
type State={city?:CityState;bilt?:BiltRouteState;code:string;roomId?:string;phase:string;mode?:string;route?:{startStation:string;candidateIds:string[];meetupNotice?:string};clueOptions?:{id:string;text:string;candidateIds:string[];family:string;referenceStation:string;direction:string}[];paused?:boolean;pausedPhase?:string|null;pauseReason?:string|null;pauseExpiresAt?:number|null;pauseBudgetRemaining?:number;sessionEnded?:boolean;deadline:number|null;players:Player[];me:{id:string;name:string;role:string;isHost:boolean};stations:MapStation[];remaining:string[];excluded:string[];manualExclusions:ManualArea[];events:Event[];clues:Event[];questionCount:number;seq:number;guesses:number;lockUntil:number;answer:string|null;target?:string;hand?:string[];captureCode?:string;captureCodeExpiresAt:number|null;captureRequest:{by:string;expiresAt:number}|null;radarBlockedUntil:number;questionCooldownUntil:number;checkins:Record<string,string>;score:number|null;result?:string;voidReason?:string;dataset:{version:string;source:string;count:number;hidingRadiusMeters:number};roundNumber:number;roundsPlanned:number;roundsCompleted:number;sessionComplete:boolean;nextHiderId?:string|null;schedule:Schedule;maximumDurationMs:number;transitionReadyAt:number|null;roundHistory:{round:number;hiderId:string;target?:string;outcome:string;score:number|null;guessesUsed?:number;guessesByPlayer?:Record<string,number>;voidReason?:string|null;clues:Event[]}[];standings:{playerId:string;name:string;rounds:number;total:number;average:number|null}[];resultSummary?:{round:number;hiderId:string;target?:string;outcome:string;score:number|null;guessesUsed?:number;clues:Event[]};hiderId:string}
type Membership={code:string;phase:string;role:string;host:boolean}
type SpectatorSnapshot={role:string;readOnly:boolean;state:{code:string;phase:string;deadline:number|null;candidates:number;clues:{seq:number;by:string;answer:string;candidateCount:number}[];results?:{outcome:string;score:number|null;voidReason?:string|null;target?:string};stations:{id:string;name:string}[]}}
const durationLabel=(milliseconds:number)=>{
 const minutes=Math.floor(milliseconds/60000),seconds=Math.floor(milliseconds%60000/1000)
 return minutes?`${minutes}m${seconds?` ${seconds}s`:''}`:`${seconds}s`
}
function App(){
 const [checkoutReturnRoom]=useState(()=> {
  const query=new URLSearchParams(location.search)
  return query.get('bilt_return')==='1'?query.get('room'):null
 })
 const [state,setState]=useState<State|null>(null)
 const [pid,setPid]=useState(localStorage.getItem('playerId')||'')
 const [sessionToken,setSessionToken]=useState(localStorage.getItem('sessionToken')||'')
 const [sessionReady,setSessionReady]=useState(false)
 const [connected,setConnected]=useState(true)
 const [lastSyncedAt,setLastSyncedAt]=useState<number|null>(null)
 const [rooms,setRooms]=useState<Membership[]>([])
 const [name,setName]=useState(localStorage.getItem('playerName')||'Guest')
 const [code,setCode]=useState(new URLSearchParams(location.search).get('room')||localStorage.getItem('roomCode')||'')
 const [activeCode,setActiveCode]=useState('')
  const roomEpoch=useRef(0)
  const [target,setTarget]=useState('')
  const [cluePreview,setCluePreview]=useState<string[]>([])
  const [scheduleDraft,setScheduleDraft]=useState<Schedule|null>(null)
  const [routeClueSelection,setRouteClueSelection]=useState('')
  const [routeModeDraft,setRouteModeDraft]=useState<RouteMode>('virtual')
 const [range,setRange]=useState('2000')
 const [direction,setDirection]=useState('north')
 const [route,setRoute]=useState('')
 const [questionFamily,setQuestionFamily]=useState<'radar'|'direction'|'transit'>('radar')
 const [notice,setNotice]=useState('')
 const [tab,setTab]=useState('auto')
 const [captureCode,setCaptureCode]=useState('')
  const [guessConfirmation,setGuessConfirmation]=useState(false)
  const [commandPending,setCommandPending]=useState(false)
 const [drawing,setDrawing]=useState(false)
  const [vertices,setVertices]=useState<LatLngTuple[]>([])
  const [practice,setPractice]=useState(false)
 const [fitSignal,setFitSignal]=useState(0)
  const [now,setNow]=useState(Date.now())
  const [showFirstUse,setShowFirstUse]=useState(localStorage.getItem('oos-onboarding-dismissed')!=='yes')
  const inviteAttempted=useRef(false)
 const commandPendingRef=useRef(false)

  const call=useCallback(async(path:string,body?:unknown,player=pid)=>{
  return apiRequest<{state:State}>(path,body!==undefined?'POST':'GET',body,{'x-session-token':sessionToken,...(!sessionToken?{'x-player-id':player}:{})})
  },[pid,sessionToken])
  const spectatorInvite=new URLSearchParams(location.search).get('spectator')
 const refreshHome=useCallback(async()=>{
  if(!(hostedMode?pid:sessionToken))return
   try{const data=await apiRequest<{rooms:Membership[]}>('/home/rooms','GET',undefined,{'x-session-token':sessionToken});setRooms(data.rooms)}
  catch(error){setNotice(error instanceof Error?error.message:'Could not load rooms')}
 },[pid,sessionToken])
 useEffect(()=>{
  let active=true
  ;(async()=>{
   try{
     await ensureHostedAuth()
     const savedToken=localStorage.getItem('sessionToken')||''
     const legacyId=localStorage.getItem('playerId')||''
     const data=await apiRequest<{session:{id:string;name:string;token:string};rooms:Membership[]}>('/session','POST',{name:localStorage.getItem('playerName')||'Guest',playerId:legacyId},{...(savedToken?{'x-session-token':savedToken}:{}),...(!savedToken&&legacyId?{'x-player-id':legacyId}:{})})
    if(!active)return
    setSessionToken(data.session.token);setPid(data.session.id);setName(data.session.name);setRooms(data.rooms)
    localStorage.setItem('sessionToken',data.session.token);localStorage.setItem('playerId',data.session.id);localStorage.setItem('playerName',data.session.name)
    setSessionReady(true)
   }catch(error){if(active){setNotice(error instanceof Error?error.message:'Could not restore guest session');setSessionReady(true)}}
  })()
  return()=>{active=false}
  },[])
  const sync=useCallback(async()=>{
     if(!activeCode||!pid||(!hostedMode&&!sessionToken))return
    const epoch=roomEpoch.current
    try{const data=await call(`/rooms/${activeCode}`);if(epoch!==roomEpoch.current)return;const wasDisconnected=!connected;setState(current=>current&&current.code===data.state.code&&data.state.seq<current.seq?current:data.state);setLastSyncedAt(Date.now());if(data.state.target)setTarget(current=>current||data.state.target!);if(wasDisconnected){setDrawing(false);setVertices([]);setGuessConfirmation(false);setNotice('Connection restored. The room snapshot was refreshed; any unsent draft was discarded. Redraw and review it before applying.')}setConnected(true)}
    catch(error){if(epoch!==roomEpoch.current)return;setConnected(false);setNotice(error instanceof Error?error.message:'Connection lost')}
    },[call,activeCode,pid,sessionToken,connected])
  useEffect(()=>{
    const roomId=state?.roomId
    if(!hostedMode||!roomId)return
    return subscribeRoom(roomId,()=>{void sync()})
  },[state?.roomId,sync])
  useEffect(()=>{sync();const timer=window.setInterval(sync,1500);return()=>window.clearInterval(timer)},[sync])
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer)},[])
 useEffect(()=>{
  if(!sessionReady||!(hostedMode?pid:sessionToken)||state||inviteAttempted.current)return
  const invite=new URLSearchParams(location.search).get('room')
  if(invite){inviteAttempted.current=true;if(rooms.some(room=>room.code===invite.toUpperCase()))void loadRoom(invite);else void enter('join')}
 },[sessionReady,pid,sessionToken,rooms,state])
 useEffect(()=>{if(sessionReady&&!state)void refreshHome()},[sessionReady,state,refreshHome])
  async function enter(kind:'create'|'join', route?:'bilt'|'city'){
   const epoch=roomEpoch.current
   try{
    localStorage.setItem('playerName',name.trim()||'Guest')
      const data=await apiRequest<{code:string;playerId:string;state:State;session?:{token:string;id:string;name:string}}>(`/rooms${kind==='join'?`/${code.toUpperCase()}/join`:''}`,'POST',{name,route},{'x-session-token':sessionToken})
     if(epoch!==roomEpoch.current)return
    if(data.session?.token){setSessionToken(data.session.token);localStorage.setItem('sessionToken',data.session.token)}
     roomEpoch.current++;setCode(data.code);setActiveCode(data.code);setPid(data.playerId);localStorage.setItem('playerId',data.playerId);localStorage.setItem('roomCode',data.code);history.replaceState(null,'',`?room=${data.code}`);setState(data.state);setNotice('');void refreshHome()
  }catch(error){if(epoch===roomEpoch.current)setNotice(error instanceof Error?error.message:'Could not join')}
   }
   async function loadRoom(roomCode:string){
    const epoch=roomEpoch.current
    try{
     const response=await call(`/rooms/${roomCode.toUpperCase()}`)
    if(epoch!==roomEpoch.current)return
    setCode(roomCode.toUpperCase());setActiveCode(roomCode.toUpperCase());localStorage.setItem('roomCode',roomCode.toUpperCase());history.replaceState(null,'',`?room=${roomCode.toUpperCase()}`);setState(response.state);setNotice('')
   }catch(error){if(epoch===roomEpoch.current)setNotice(error instanceof Error?error.message:'Could not rejoin room')}
  }
   function goHome(){roomEpoch.current++;setActiveCode('');setState(null);setCluePreview([]);localStorage.removeItem('roomCode');history.replaceState(null,'',location.pathname);setNotice('');void refreshHome()}
  async function command(type:string,payload:Record<string,unknown>={}){
   if(!connected){setNotice('Reconnecting — actions are paused until the room is back online.');return}
    if(commandPendingRef.current)return
    commandPendingRef.current=true
    setCommandPending(true)
    const epoch=roomEpoch.current
   try{const id=crypto.randomUUID();const data=await call(`/rooms/${activeCode}/command`,{id,type,payload});if(epoch!==roomEpoch.current)return;setState(current=>current&&data.state.seq<current.seq?current:data.state);setLastSyncedAt(Date.now());setNotice('')}
    catch(error){if(epoch!==roomEpoch.current)return;setNotice(error instanceof Error?error.message:'Command rejected')}
    finally{commandPendingRef.current=false;setCommandPending(false)}
 }

    if(spectatorInvite)return <Spectator invite={spectatorInvite}/>
    if(!sessionReady)return <main className="app-shell"><header className="topbar"><a className="brand"><span className="brand-mark"><Eye size={19}/></span>OUT OF <b>SIGHT</b></a></header><section className="lobby"><div className="eyebrow">{hostedMode?'RESTORING HOSTED GUEST SESSION':'RESTORING LOCAL GUEST SESSION'}</div><p>Loading your saved rooms…</p>{notice&&<p role="alert">{notice}</p>}</section></main>
   if(!state&&practice)return <Practice sessionToken={sessionToken} onExit={()=>setPractice(false)}/>
    if(!state)return <GuestHome name={name} setName={setName} code={code} setCode={setCode} rooms={rooms} notice={notice} canUseRooms={sessionReady&&Boolean(hostedMode?pid:sessionToken)} onCreate={()=>void enter('create')} onCreateCity={()=>void enter('create','city')} onCreateBilt={hostedMode?()=>void enter('create','bilt'):undefined} onJoin={()=>void enter('join')} onRejoin={room=>void loadRoom(room)} onPractice={()=>setPractice(true)} onSignOut={()=>{localStorage.removeItem('sessionToken');localStorage.removeItem('playerId');localStorage.removeItem('roomCode');setSessionToken('');setPid('');setRooms([]);setNotice('Signed out. Reload to start a new guest session.')}}/>

  const isHider=state.me.role==='hider'
  function leaveRoom(){void command('leave').then(goHome)}
 const stationById=new Map(state.stations.map(station=>[station.id,station]))
 const targetStation=state.stations.find(station=>station.id===state.target)
  const routeStations=state.route?state.stations.filter(station=>state.route!.candidateIds.includes(station.id)):state.stations
  const referenceId=state.bilt&&!isHider?((state.remaining.includes(target)&&target)||state.remaining[0]||''):target||(state.route&&state.phase==='hiding'&&!isHider?state.route.startStation:undefined)||routeStations[0]?.id||''
  const referenceStation=stationById.get(referenceId)
   const checkedIn=state.checkins[state.me.id]===referenceId
  const routeModeSelected:RouteMode=state.route?'lower-manhattan':routeModeDraft
  const routeOptionsForHider=(state.clueOptions||[]).map(option=>({
    id:option.id,
    text:option.text,
    candidateStations:option.candidateIds.map(id=>stationById.get(id)?.name||id),
  } satisfies RouteCluePreview))
  const routeSelectedOption=routeOptionsForHider.some(option=>option.id===routeClueSelection)?routeClueSelection:routeOptionsForHider[0]?.id||''
  const routeStartCheckedIn=!!state.route&&state.players.some(player=>player.role==='seeker'&&state.checkins[player.id]===state.route!.startStation)
  const routeMapStations=state.route?state.stations.filter(station=>state.route!.candidateIds.includes(station.id)||(!isHider&&state.phase==='hiding'&&station.id===state.route!.startStation)):state.stations
  const clues=state.clues||[]
  const latestClue=clues[clues.length-1]
 const routeOptions=[...new Set(state.stations.flatMap(station=>station.services))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))
 const manualOut=new Set(state.excluded)
 const visibleCandidates=state.remaining.filter(id=>!manualOut.has(id))
 const ownAreaCount=state.manualExclusions.filter(area=>area.byId===state.me.id).length
 const previewRing=vertices.map(([lat,lon])=>[lon,lat] as [number,number])
 const previewStations=vertices.length>=3?state.stations.filter(station=>pointInPolygon(station.lon,station.lat,previewRing)):[]
 const previewNew=previewStations.filter(station=>state.remaining.includes(station.id)&&!manualOut.has(station.id))
   const activeTab=state.bilt&&['auto','Questions','Hider feed'].includes(tab)?'Clues':state.route?(tab==='auto'||tab==='Questions'||tab==='Hider feed'?'Map':tab):tab==='auto'?(isHider?'Hider feed':'Questions'):tab
 const questionCount=state.questionCount
 const currentPhase=state.phase
 const jammed=now<state.radarBlockedUntil
 const cooling=now<state.questionCooldownUntil
   const needsCheckIn=questionFamily!=='transit'&&!checkedIn
 const canAsk=state.phase==='seeking'&&!isHider&&!state.city?.challenge&&(!!state.city||questionCount<8&&!jammed&&!cooling)&&!needsCheckIn
  const overlays=clues.slice(-8) as MapClue[]
  const displayDeadline=state.phase==='clue_choice'&&state.bilt?state.bilt.choiceDeadline:state.deadline
  const remainingSeconds=displayDeadline?Math.max(0,Math.ceil((displayDeadline-now)/1000)):null
  const guidance=state.city&&state.phase==='hiding'
   ?isHider?{title:'Lock a hiding station',detail:'Choose any station on the citywide board.'}:{title:'Wait for the hider',detail:'The search starts when the hider locks their station.'}
   :state.city&&state.phase==='seeking'
   ?isHider?{title:'Stay near your hiding station',detail:'Explore nearby or play earned curses.'}:{title:'Find the hiding station',detail:state.city.challenge?'Complete the active curse to resume asking and guessing.':'Ask unlimited questions. Each three answers earn the hider a curse.'}
   :state.bilt&&['clue_choice','seeking','endgame'].includes(state.phase)
   ?state.phase==='clue_choice'?{title:'First clue',detail:'The hider chooses which clue to share.'}:state.phase==='endgame'?{title:'Meet and confirm the catch',detail:'Use the capture code when you are together.'}:{title:isHider?'Stay hidden':'Follow the clues',detail:isHider?'Watch the round progress while the seeker travels.':'Guess with the clues you have or take the optional Bilt detour.'}
   :state.phase==='clue_choice'
    ?isHider?{title:'Choose the first route clue',detail:'Compare the truthful clue previews and publish one before the choice timer ends.'}:{title:'Waiting for the hider to choose a clue',detail:'The two clue options and their previews are private to the hider. One truthful clue will be published shortly.'}
    :state.phase==='hiding'&&state.route
     ?isHider?{title:'Lock your Lower Manhattan hiding station',detail:routeStartCheckedIn?'The seeker checked in at Union Square. Choose one of the eight route stations and lock it to start the clue choice.':'Choose a route station, then wait for the seeker to check in at Union Square before locking.'}:{title:'Check in at Union Square',detail:routeStartCheckedIn?'Union Square check-in confirmed. The hider can now lock a route station.':'Check in at the Union Square starting checkpoint. The hider cannot lock until you check in.'}
    :state.phase==='hiding'
   ?isHider?{title:'Choose and lock your hiding station',detail:'Pick any station complex on the map or in the list. Lock it before the head-start timer expires; seekers cannot see your choice.'}:{title:'Wait for the hider to lock in',detail:'The hider is choosing a station during the head start. Seeking and questions begin automatically when they lock it.'}
    :state.phase==='seeking'&&state.route
     ?isHider?{title:'Stay hidden while the seeker follows the clue',detail:'The seeker can check in and guess one of the route stations. No questions or location feed are used in this rehearsal.'}:{title:'Follow the clue and choose your direct path',detail:'Use the published clue and station board, then check in at any candidate station to guess. The round clock keeps running.'}
    :state.phase==='seeking'
    ?isHider?{title:'Stay hidden while seekers investigate',detail:'The seeking countdown starts as soon as you lock your station and keeps running whether or not seekers ask a question. Questions are answered automatically. You can play a card from Hider feed; otherwise wait for a guess or the round timer.'}:{title:canAsk?'Ask a clue or investigate a station':'Continue when the team is ready',detail:!state.city&&questionCount>=8?'The shared eight-question limit is reached. Check in at a station to guess, or wait for the next round event.':!state.city&&jammed?`Signal Jam · questions unlock in ${Math.ceil((state.radarBlockedUntil-now)/1000)}s.`:!state.city&&cooling?`Team cooldown · questions unlock in ${Math.ceil((state.questionCooldownUntil-now)/1000)}s.`:needsCheckIn?'Check in at the selected reference station before asking Radar or Direction. Transit questions do not need check-in.':'The seeking countdown starts when the hider locks their station and runs whether or not anyone asks a question. Ask a preset clue, then check in and submit a station guess.'}
    :state.phase==='endgame'
     ?isHider?{title:state.captureRequest?'Confirm or dispute the capture':'Wait for the seeker to enter your capture code',detail:'The code is short-lived. Confirm only when the face-to-face capture is genuine; disputing voids the round.'}:{title:state.captureRequest?'Wait for hider confirmation':'Enter the hider’s capture code',detail:'The correct station has been found. Mutual confirmation is required to complete a scored capture.'}
     :{title:state.phase==='complete'?'Review results and standings':'Review the void reason',detail:state.bilt||state.city?'This hunt is finished.':state.sessionComplete?'The rotation is complete. The host can start a rematch.':state.me.isHost?'Start the next player’s turn when everyone is ready.':'Wait for the host to start the next turn.'}

 function selectStation(id:string){
  if(isHider&&currentPhase==='hiding')setTarget(id)
  else if(!isHider&&currentPhase==='seeking'){setGuessConfirmation(false);setTarget(id)}
 }
 function applyArea(){
  if(vertices.length<3)return
  command('lasso',{coordinates:vertices.map(([lat,lon])=>[lon,lat])})
  setDrawing(false);setVertices([])
 }
  function askQuestion(){
  if(questionFamily==='radar')command('radar',{station:referenceId,km:Number(range)/1000})
  else if(questionFamily==='direction')command('direction',{station:referenceId,direction})
  else command('transit',{station:referenceId,route})
  }
  async function inviteSpectator(){
    try{
     const result=await apiRequest<{invite:string}>(`/rooms/${activeCode}/spectator-invite`,'POST',{}, {'x-session-token':sessionToken})
    const url=`${location.origin}${location.pathname}?spectator=${result.invite}`
    await navigator.clipboard?.writeText(url)
    setNotice(`Spectator invitation copied: ${url}`)
   }catch(error){setNotice(error instanceof Error?error.message:'Could not create spectator invitation')}
   }
   function configureRoute(mode:RouteMode){
    setRouteModeDraft(mode)
    void command('configure-route',{mode:mode==='lower-manhattan'?'route':'virtual'})
   }
   function publishRouteClue(optionId:string){
    void command('choose-clue',{optionId})
   }

  const lobbySchedule=scheduleDraft||state.schedule
  const lobbyPlayers=state.players.filter(player=>!player.departed).length
  const lobbyMaximumMs=lobbyPlayers*lobbySchedule.roundsPerPlayer*(lobbySchedule.headStartMs+lobbySchedule.seekingCapMs+lobbySchedule.transitionBufferMs)
  const reconnectingPlayer=state.players.find(player=>!player.departed&&!player.connected)
  const scheduleDirty=!!scheduleDraft&&JSON.stringify(scheduleDraft)!==JSON.stringify(state.schedule)
  const startBlockReason=!connected?'Reconnect to the room before starting.'
    :lobbyPlayers<2?'Invite at least one more player and wait for them to join.'
    :reconnectingPlayer?`Waiting for ${reconnectingPlayer.name} to reconnect.`
    :lobbyMaximumMs>lobbySchedule.durationCeilingMs?'Shorten the session plan or raise its duration ceiling.'
    :scheduleDirty?'Save the edited session plan before starting.':''
  if(state.phase==='lobby')return <main className="app-shell">
      <header className="topbar"><a className="brand" onClick={goHome}><span className="brand-mark"><Eye size={19}/></span>OUT OF <b>SIGHT</b></a><span className="room-pill">ROOM <b>{state.code}</b> · LOBBY</span>{state.me.isHost&&<button className="secondary-button" onClick={()=>void inviteSpectator()}>INVITE SPECTATOR</button>}<button className="secondary-button" onClick={goHome}>HOME</button><button className="secondary-button" onClick={leaveRoom}>LEAVE ROOM</button></header>
    <section className="lobby room-lobby"><div className="eyebrow">ROOM LOBBY · {lobbyPlayers}/{state.bilt||state.city?2:4} PLAYERS</div><h1>Gather your crew.</h1><p>Share this invite URL. The host can start once at least two players are connected.</p><div className="share-row"><input readOnly value={`${location.origin}${location.pathname}?room=${state.code}`} aria-label="Room invite URL"/><button className="secondary-button" onClick={()=>{void navigator.clipboard?.writeText(`${location.origin}${location.pathname}?room=${state.code}`).catch(()=>setNotice('Copy unavailable here. Select and copy the invite URL above.'))}}>COPY INVITE</button></div><div className="lobby-presence">{state.players.map(player=><div className="player" key={player.id}><span className="player-avatar purple">{player.name[0]}</span><span><b>{player.name}{player.host?' · host':''}</b><small>{player.departed?'left room':player.id===state.me.id?'you':player.role} · {player.departed?'departed':player.connected?'present':'reconnecting'}</small></span><i className={player.connected?'online':'offline-dot'}/></div>)}</div>
     {state.bilt&&<section className="schedule-panel">
       <h2>Union Square subway hunt</h2>
       <p>Two players · one round · 40 minutes to seek.</p>
       {state.players.length<2?<p>Share the room link to invite the hider.</p>:isHider?<div>
        <label>Hiding station <select disabled={state.bilt.locked||commandPending} value={state.bilt.locked?state.target||target:target} onChange={event=>setTarget(event.target.value)}>
         <option value="">Choose a station</option>
         {state.stations.map(station=><option key={station.id} value={station.id}>{station.name}</option>)}
        </select></label>
        <button className="secondary-button" disabled={state.bilt.locked||!target||commandPending} onClick={()=>void command('bilt-prepare',{station:target})}>{state.bilt.locked?'Station locked':'Lock hiding station'}</button>
        {state.bilt.meetup&&<p>Wait at street level near {state.bilt.meetup}.</p>}
       </div>:<button className="secondary-button" disabled={state.bilt.startChecked||commandPending} onClick={()=>void command('bilt-prepare',{station:'602'})}>{state.bilt.startChecked?'Checked in at Union Square':'Check in at Union Square'}</button>}
       <p>{state.bilt.locked?'Hiding station locked.':'Waiting for the hider to lock a station.'}</p>
       {state.me.isHost&&<button className="primary-button" disabled={!state.bilt.locked||!state.bilt.startChecked||commandPending} onClick={()=>void command('start')}>Start Bilt round</button>}
      </section>}
      {!state.bilt&&!state.city&&(state.me.isHost?<RouteHostModePicker value={routeModeSelected} disabled={!connected||commandPending} onChange={configureRoute}/>:<section className="route-rehearsal"><h2>Game format</h2><p>{state.route?'Lower Manhattan route rehearsal · simulated check-ins':'Virtual room · existing station-map rules'}</p>{state.route&&<p className="route-rehearsal-notice">Rehearsal only. No physical route or meetup point has been vetted.</p>}</section>)}
      {state.route&&<section className="schedule-panel"><h2>Ready to rehearse?</h2><p>Two players, one round. The seeker checks in at Union Square before the hider locks a station.</p>{state.me.isHost?<button className="primary-button" disabled={!connected||lobbyPlayers!==2||Boolean(reconnectingPlayer)||commandPending} onClick={()=>command('start')}>START REHEARSAL</button>:<p>Waiting for the host to start.</p>}</section>}
      {state.city&&<section className="schedule-panel">
       <h2>Citywide subway hunt</h2><p>Two players · unlimited guesses · no time limit.</p>
       {state.me.isHost?<button className="primary-button" disabled={!connected||lobbyPlayers!==2||Boolean(reconnectingPlayer)||commandPending} onClick={()=>void command('start')}>Start citywide hunt</button>:<p>Waiting for the host to start.</p>}
      </section>}
      {!state.bilt&&!state.city&&!state.route&&<section className="schedule-panel" aria-labelledby="schedule-heading"><h2 id="schedule-heading">Plan this session</h2><p>Set equal hiding turns and time limits. The maximum includes every turn plus the separate transition buffer.</p>
      {state.me.isHost?<><label>Rounds per player<input type="number" min="1" max="10" value={lobbySchedule.roundsPerPlayer} onChange={e=>setScheduleDraft({...lobbySchedule,roundsPerPlayer:Number(e.target.value)})}/></label>
       <label>Head start (seconds)<input type="number" min="0" value={lobbySchedule.headStartMs/1000} onChange={e=>setScheduleDraft({...lobbySchedule,headStartMs:Number(e.target.value)*1000})}/></label>
       <label>Seeking cap (seconds)<input type="number" min="1" value={lobbySchedule.seekingCapMs/1000} onChange={e=>setScheduleDraft({...lobbySchedule,seekingCapMs:Number(e.target.value)*1000})}/></label>
       <label>Transition buffer (seconds)<input type="number" min="0" value={lobbySchedule.transitionBufferMs/1000} onChange={e=>setScheduleDraft({...lobbySchedule,transitionBufferMs:Number(e.target.value)*1000})}/></label>
       <label>Duration ceiling (minutes)<input type="number" min="1" value={lobbySchedule.durationCeilingMs/60000} onChange={e=>setScheduleDraft({...lobbySchedule,durationCeilingMs:Number(e.target.value)*60000})}/></label>
       <p role="status">Maximum: {Math.ceil(lobbyMaximumMs/60000)} min of {Math.ceil(lobbySchedule.durationCeilingMs/60000)} min ceiling · {lobbyMaximumMs>lobbySchedule.durationCeilingMs?'OVER CEILING — adjust the schedule before saving.':'within ceiling'}. After a round ends, the transition buffer is a pause before the next turn—not unused seeking time.</p>
       <button className="secondary-button" disabled={!scheduleDraft||lobbyPlayers<2} onClick={()=>{if(scheduleDraft)void command('configure-schedule',scheduleDraft)}}>SAVE SESSION PLAN</button>
        <button className="primary-button" aria-describedby={startBlockReason?'start-block-reason':undefined} disabled={Boolean(startBlockReason)} onClick={()=>command('start')}>START {lobbyPlayers*lobbySchedule.roundsPerPlayer} EQUAL TURNS</button>
        {startBlockReason&&<p id="start-block-reason" role="status">{startBlockReason}</p>}</>:<p>Waiting for the host to start. Host plan: {state.schedule.roundsPerPlayer} turn(s) per player · maximum {Math.ceil(state.maximumDurationMs/60000)} min.</p>}
      </section>}
      {notice&&<p role="alert">{notice}</p>}
      {!state.bilt&&!state.city&&<small>{state.route?'Lower Manhattan route rehearsal · Union Square start · one seeking clue · direct station guessing.':'A fixed equal rotation gives every player the same number of hiding turns. Roles and scores persist for this room.'}</small>}</section>
  </main>

  return <main className="app-shell">
      <header className="topbar"><a className="brand" onClick={goHome}><span className="brand-mark"><Eye size={19}/></span>OUT OF <b>SIGHT</b></a><div className="room-pill"><span className={connected?'live-dot':'offline-dot'}/>{connected?'CONNECTED':'RECONNECTING'} · ROUND {state.roundNumber}/{state.roundsPlanned} · ROOM <b>{state.code}</b></div>{state.me.isHost&&<button className="secondary-button" disabled={!connected} onClick={()=>void inviteSpectator()}>INVITE SPECTATOR</button>}<button className="secondary-button home-link" onClick={goHome}>HOME</button><button className="secondary-button" disabled={!connected} onClick={leaveRoom}>LEAVE ROOM</button></header>
    {!connected&&<div className="api-notice" role="status" aria-live="polite">OFFLINE · READ ONLY — showing last confirmed room state. Shared actions are paused; nothing is queued. Last sync: {lastSyncedAt?new Date(lastSyncedAt).toLocaleTimeString():'not yet synced'}.</div>}
    <section className="gamebar"><div className="round-info"><div className="eyebrow">ROUND {String(state.roundNumber).padStart(2,'0')} <span>•</span> {state.phase.toUpperCase()}</div><h1>{state.sessionEnded?'Session ended':state.phase==='paused'?'Session paused':state.phase==='complete'?'Round complete':state.phase==='void'?'Round void':isHider?'Stay out of sight':'Find the hider'}</h1><p>{state.sessionEnded?(state.voidReason||'Session ended by the host.'):isHider?'Only you can see your committed station.':`${visibleCandidates.length} visible candidates · ${state.remaining.length} remain after hard clues.`}</p></div><div className="game-stats"><div className="stat"><Users size={16}/><span><small>PLAYERS</small><b>{state.players.length}</b></span></div><b>YOU · {state.me.role.toUpperCase()}</b></div></section>
     <section className="objective" aria-labelledby="objective-title"><div><span className="eyebrow">YOUR NEXT ACTION · {state.me.role.toUpperCase()} · {state.phase.toUpperCase()}</span><h2 id="objective-title" aria-live="polite">{guidance.title}</h2><p>{guidance.detail}</p>{remainingSeconds!==null&&['hiding','clue_choice','seeking','endgame'].includes(state.phase)&&<small className="objective-timer">{state.phase==='clue_choice'?'CLUE CHOICE ENDS':'ROUND TIME REMAINING'} · {Math.floor(remainingSeconds/60)}:{String(remainingSeconds%60).padStart(2,'0')}</small>}</div>{showFirstUse&&<div className="first-use"><span>First time? Follow the next action. The full rules are on Home.</span><button type="button" className="text-button" onClick={()=>{setShowFirstUse(false);localStorage.setItem('oos-onboarding-dismissed','yes')}}>Dismiss</button></div>}</section>
    <a className="skip-link" href="#round-tools">Skip to round tools</a>
   <nav className="round-shortcuts" aria-label="Round shortcuts">
     <a href="#round-map">Map</a>
      {!state.route&&!isHider&&state.phase==='seeking'&&<>{!state.bilt&&<a href="#round-tools" onClick={()=>setTab('Questions')}>Ask a question</a>}<a className="shortcut-primary" href="#station-guess-heading">Guess a station</a></>}
      {state.route&&!isHider&&state.phase==='seeking'&&<a className="shortcut-primary" href="#station-guess-heading">Guess a station</a>}
      {state.route&&!isHider&&state.phase==='hiding'&&<a className="shortcut-primary" href="#route-union-checkin">Union Square check-in</a>}
     {isHider&&state.phase==='hiding'&&<a className="shortcut-primary" href="#hide-station-heading">Lock station</a>}
     {!state.bilt&&!state.route&&isHider&&state.phase==='seeking'&&<a href="#round-tools" onClick={()=>setTab('Hider feed')}>Hider feed</a>}
     {state.phase==='endgame'&&<a className="shortcut-primary" href="#capture-heading">Capture</a>}
     {['complete','void'].includes(state.phase)&&<a className="shortcut-primary" href="#result-heading">Round results</a>}
    </nav>
     {notice&&<p className="api-notice" role="alert">{notice}</p>}
    {state.city&&<CityHunt key={state.code} city={state.city} code={state.code} phase={state.phase} hider={isHider}
      hand={state.hand||[]} questions={state.questionCount} pending={commandPending||!connected} now={now}
      command={command}/>}
    {state.bilt&&<BiltRoute key={state.code} route={state.bilt} phase={state.phase} code={state.code} isHider={isHider} pending={commandPending||!connected} now={now} returnFromCheckout={checkoutReturnRoom===state.code} clue={latestClue?.answer} stationName={id=>stationById.get(id)?.name||id} previewChoice={setCluePreview} command={command} sync={sync}/>}
     {state.route?.meetupNotice&&state.phase==='endgame'&&<p className="route-rehearsal-notice" role="note">{state.route.meetupNotice}</p>}
     {state.route&&state.phase==='hiding'&&!isHider&&<div className="phase-action" id="route-union-checkin">
       <h2>Union Square starting checkpoint</h2>
       <p>Check in here before the hider can lock a station. This is a simulated player attestation, not GPS verification or navigation.</p>
       <button className="primary-button" disabled={!connected||routeStartCheckedIn||commandPending} onClick={()=>command('checkin',{station:state.route!.startStation})}><MapPin size={15}/>{routeStartCheckedIn?'CHECKED IN AT UNION SQUARE':'CHECK IN AT UNION SQUARE'}</button>
       {routeStartCheckedIn&&<p role="status">Check-in confirmed. Waiting for the hider to lock a route station.</p>}
     </div>}
     {state.phase==='hiding'&&isHider&&<div className="phase-action" aria-labelledby="hide-station-heading"><h2 id="hide-station-heading" tabIndex={-1}>{state.route?'Lock your Lower Manhattan station':'Lock your hiding station'}</h2><p>{state.route?'Choose one of the eight route stations. Your selection stays private. The seeker must check in at Union Square before you can lock.':'Choose a station on the map or list. Your choice is private. Lock to start the search.'}</p><div className="select-wrap"><select aria-label="Hiding station" value={target} onChange={event=>setTarget(event.target.value)}><option value="">Choose a station complex</option>{(state.route?routeStations:state.stations).map(station=><option value={station.id} key={station.id}>{station.name}</option>)}</select></div>{state.route&&!routeStartCheckedIn&&<p role="status">Waiting for the seeker to check in at Union Square.</p>}<button className="primary-button" disabled={!connected||!target||commandPending||(!!state.route&&!routeStartCheckedIn)} onClick={()=>command('lock',{station:target})}>LOCK HIDING STATION</button></div>}
     {state.route&&state.phase==='clue_choice'&&isHider&&<RouteHiderClueChoice
       options={routeOptionsForHider}
       selectedId={routeSelectedOption}
       onSelect={setRouteClueSelection}
       onPublish={()=>publishRouteClue(routeSelectedOption)}
       secondsRemaining={remainingSeconds??undefined}
       disabled={!connected}
       pending={commandPending}
     />}
     {state.route&&state.phase==='clue_choice'&&!isHider&&<RouteSeekerCluePanel status="waiting"/>}
     {state.route&&state.phase==='seeking'&&!isHider&&latestClue&&<RouteSeekerCluePanel status="published" clue={latestClue.answer||'First clue published'} remainingStations={state.remaining.map(id=>stationById.get(id)?.name||id)}/>}
     {!isHider&&state.phase==='seeking'&&<div className="phase-action guess-controls" aria-labelledby="station-guess-heading">
      <div className="phase-action-title"><h2 id="station-guess-heading" tabIndex={-1}>Guess a station</h2><span>{state.city?'+5 min per wrong guess':`${state.guesses}/3 remaining`}</span></div>
       <p>Select a station on the map or below. Check in first, then confirm your guess.</p>
       <label className="field-label" htmlFor="guess-station">Station to guess</label>
        <div className="phase-action-row"><div className="select-wrap"><select id="guess-station" value={referenceId} onChange={event=>selectStation(event.target.value)}>{(state.bilt?state.stations.filter(station=>state.remaining.includes(station.id)):routeStations).map(station=><option value={station.id} key={station.id}>{station.name}</option>)}</select></div><button className="secondary-button" disabled={!connected||checkedIn||commandPending} onClick={()=>command('checkin',{station:referenceId})}><MapPin size={15}/>{checkedIn?'CHECKED IN':'CHECK IN AT THIS STATION'}</button></div>
      <div className="guess-status" role="status">{state.city?.challenge?'Complete the active curse before guessing.':!state.city&&state.guesses<=0?'No guesses remaining.':!checkedIn?'Check in here before guessing.':!state.city&&now<state.lockUntil?`Wrong-guess lockout · ${Math.ceil((state.lockUntil-now)/1000)} seconds remaining.`:'Check-in accepted. It does not disclose the hider.'}</div>
       <button className="primary-button guess-submit" disabled={!!state.city?.challenge||!connected||!checkedIn||(!state.city&&(state.guesses<=0||now<state.lockUntil))||commandPending} onClick={()=>setGuessConfirmation(true)}><MapPin size={15}/> GUESS {referenceStation?.name||'SELECTED STATION'}</button>
       {guessConfirmation&&<div className="confirmation-panel" role="group" aria-labelledby="guess-confirm-title">
        <h3 id="guess-confirm-title">{state.city?'Confirm station guess?':'Spend one shared guess?'}</h3>
        <p>This will guess <strong>{referenceStation?.name||'the selected station'}</strong>{state.city?'. A wrong guess adds five minutes to the hider’s score.':` and use one of the team’s ${state.guesses} remaining guesses. A wrong guess starts a 15-second team lockout.`}</p>
        <button className="primary-button" disabled={commandPending||!!state.city?.challenge} onClick={async()=>{setGuessConfirmation(false);await command('guess',{station:referenceId})}}>{commandPending?'SUBMITTING…':'CONFIRM GUESS'}</button>
        <button className="secondary-button" onClick={()=>setGuessConfirmation(false)}>{state.city?'CANCEL':'CANCEL · SPEND NOTHING'}</button>
       </div>}
     </div>}
     {state.city&&state.phase==='endgame'&&<p className="phase-action">Use the capture code to simulate meeting at the guessed station.</p>}
     {state.phase==='endgame'&&<div className="phase-action endgame-controls"><h3 id="capture-heading" tabIndex={-1}>Capture · station revealed</h3>{isHider?<><p>Your next step: give the seeker your 6-digit code in person. It expires at {state.captureCodeExpiresAt?new Date(state.captureCodeExpiresAt).toLocaleTimeString(): 'expiry'}; a fresh code will then appear.</p><p><strong className="capture-code">{state.captureCode||'—'}</strong></p>{state.captureRequest?<><p role="status">The seeker entered your code and is asking you to confirm the capture. Confirm only if you agree; dispute voids the round without a score.</p><button className="primary-button" disabled={commandPending} onClick={()=>command('capture',{action:'confirm'})}>CONFIRM CAPTURE</button><button className="secondary-button dispute-button" disabled={commandPending} onClick={()=>command('capture',{action:'dispute'})}>DISPUTE · VOID ROUND</button><small>Request expires in {Math.max(0,Math.ceil((state.captureRequest.expiresAt-now)/1000))} seconds. If it expires, the seeker can retry with a fresh code.</small></>:<p role="status">Waiting for the seeker to enter your code. The code refreshes after expiry.</p>}</>:<>{state.captureRequest?<div role="status"><p>Request sent. Your next step is to wait for the hider to confirm or dispute.</p><p>The request expires in {Math.max(0,Math.ceil((state.captureRequest.expiresAt-now)/1000))} seconds. If it expires, enter the refreshed code and request again.</p></div>:<><p>Your next step: ask the hider for their current code, then enter it here. The code expires after 60 seconds.</p><label className="field-label" htmlFor="capture-code">6-DIGIT CAPTURE CODE</label><input id="capture-code" className="capture-input" aria-label="6-digit capture code" autoComplete="one-time-code" inputMode="numeric" maxLength={6} value={captureCode} onChange={event=>setCaptureCode(event.target.value.replace(/\D/g,''))} placeholder="6-digit code"/><button className="primary-button" disabled={captureCode.length!==6||commandPending} onClick={()=>command('capture',{action:'request',code:captureCode})}>REQUEST MUTUAL CONFIRMATION</button></>}</>}</div>}
     {['complete','void'].includes(state.phase)&&<section className="phase-action result-panel" aria-labelledby="result-heading" tabIndex={-1}>
       <div className="eyebrow">ROUND {state.roundNumber} OF {state.roundsPlanned} · RESULT</div><h2 id="result-heading" tabIndex={-1}>{state.result==='forfeit'?'Hider forfeited':state.result==='survived'?'Hider stayed hidden':state.result==='captured'?'Capture confirmed':'Round void · unranked'}</h2>
       {state.route?.meetupNotice&&<p className="route-rehearsal-notice" role="note">{state.route.meetupNotice}</p>}
      {state.result==='void'?<p>{state.voidReason}</p>:<p><b>{state.score} seconds</b> · {state.resultSummary?.outcome==='captured'?'capture confirmed':state.resultSummary?.outcome==='survived'?(state.route&&state.guesses===0?'all three guesses used':'seeking time limit'):'hider forfeit'}</p>}
      <p>Revealed station: <strong>{targetStation?.name||'Unavailable'}</strong></p>
       <div className="next-turn-preview" aria-live="polite">{state.sessionComplete?<><b>Rotation complete</b><span>All scheduled hiding turns are finished.</span></>:<><b>Round {state.roundNumber+1} of {state.roundsPlanned}</b><span>Next hider: {state.players.find(player=>player.id===state.nextHiderId)?.name||'up next'} · everyone else seeks</span>{state.schedule.transitionBufferMs>0&&<small>{now<(state.transitionReadyAt||0)?`Transition pause · next turn in ${Math.ceil(((state.transitionReadyAt||now)-now)/1000)}s`:'Transition pause complete. The seeking clock has already ended.'}</small>}</>}</div>
      <div className="section-title">ROUND CLUES · {state.resultSummary?.clues?.length||0}</div>{state.resultSummary?.clues?.length?state.resultSummary.clues.map(clue=><div className="clue-entry" key={`result-${clue.seq}`}><b>{(clue.family||clue.type).toUpperCase()} · {clue.by}</b><p>{clue.answer}</p></div>):<small>No questions asked this round.</small>}
      <p>{state.roundsCompleted}/{state.roundsPlanned} scheduled turns complete</p>
      {state.resultSummary?.guessesUsed!==undefined&&<p>Team guesses this round: <strong>{state.resultSummary.guessesUsed}{state.city?'':' of 3'}</strong></p>}
      <RoundLeaderboard players={state.standings} rounds={state.roundHistory}/>
        {state.me.isHost&&!state.sessionComplete&&<><button className="primary-button next-round-button" disabled={!connected||now<(state.transitionReadyAt||0)} onClick={()=>command('next-round')}>{state.phase==='void'?'RETRY THIS TURN':'START NEXT PLAYER’S TURN'}</button>
         {!connected?<p>Reconnect to start the next turn.</p>:now<(state.transitionReadyAt||0)&&<p>Next turn available in {Math.ceil(((state.transitionReadyAt||0)-now)/1000)} seconds.</p>}</>}
      {!state.me.isHost&&!state.sessionComplete&&<p className="lobby-waiting">Waiting for {state.players.find(player=>player.host)?.name||'the host'} to start the next turn…</p>}
      {!state.bilt&&!state.city&&state.sessionComplete&&state.me.isHost&&<button className="primary-button next-round-button" onClick={()=>command('rematch')}>PLAY AGAIN · SAME ROOM</button>}
      {!state.bilt&&!state.city&&state.sessionComplete&&!state.me.isHost&&<p className="session-finished">Rotation complete. Waiting for the host to start a rematch.</p>}
     </section>}
  <section className="workspace">
    <div className="map-panel" id="round-map" tabIndex={-1}>
     <div className="map-heading"><div><span className="eyebrow">{state.route?'LOWER MANHATTAN REHEARSAL':'MTA COMPLEXES'} · {state.dataset.version}</span><h2>{state.route?'Route station board':'New York City subway stations'}</h2></div><button className="icon-button fit-map" title="Fit all stations" aria-label="Fit map to all stations" onClick={()=>setFitSignal(value=>value+1)}><ZoomIn size={17}/><span>FIT</span></button></div>
     <GameMap stationPins={!!state.city} stations={routeMapStations} remaining={state.bilt&&state.phase==='clue_choice'&&isHider&&cluePreview.length?cluePreview:state.remaining} excluded={state.excluded} target={state.target} selectedStation={target||undefined} revealTarget={isHider||state.phase==='endgame'||state.phase==='complete'} clues={overlays} areas={state.manualExclusions} drawing={!state.route&&!state.bilt&&drawing} vertices={vertices} onMapPoint={point=>setVertices(current=>[...current,point])} onStationClick={selectStation} fitSignal={fitSignal}/>
    {!state.bilt&&<div className="area-tools">
      {!state.route&&!isHider&&state.phase==='seeking'&&<><div className="area-tool-row"><button className={`secondary-button ${drawing?'engaged':''}`} onClick={()=>{setDrawing(value=>!value);setVertices([])}}>{drawing?'CANCEL DRAWING':'MARK AREA TO SET ASIDE'}</button><button className="text-button" disabled={!ownAreaCount} onClick={()=>command('undo')}><RotateCcw size={13}/> Undo my latest area</button></div>{drawing&&<div className="lasso-actions"><span>{vertices.length} vertices · preview removes up to <b>{previewNew.length}</b> currently visible candidates. Polygon boundaries count as inside.</span><button className="primary-button" disabled={vertices.length<3||vertices.length>80} onClick={applyArea}>SET ASIDE THESE STATIONS</button><button className="text-button" onClick={()=>setVertices([])}>Clear vertices</button>{vertices.length>0&&<ol className="vertex-list" aria-label="Area vertices">{vertices.map(([lat,lon],index)=><li key={`${lat},${lon},${index}`}><span>Vertex {index+1}: {lat.toFixed(5)}, {lon.toFixed(5)}</span><button type="button" className="text-button" aria-label={`Remove vertex ${index+1}`} onClick={()=>setVertices(current=>current.filter((_,i)=>i!==index))}>Remove</button></li>)}</ol>}</div>}</>}
      <div className="map-status"><span><Shield size={14}/> {state.route?'Route clues are server-published; check-ins are simulated.':'Hard clues stay separate from your undoable manual areas.'}</span><span>{state.route?`${state.remaining.length} candidates`:`${state.manualExclusions.length} active · ${ownAreaCount} yours`}</span></div>
    </div>}
     <div className="map-footer"><span>{state.route?'Virtual rehearsal · not for navigation':'Offline station layer · MTA/data.ny.gov attribution · not for navigation'}</span><span>{state.bilt||state.city?'Street-level meetup · use your phone while stopped':state.route?'Route candidates only':'500 m hide-zone circles'}</span></div>
   </div>
    <aside className="sidebar" id="round-tools" aria-label="Round tools" tabIndex={-1}>
     {!isHider&&latestClue&&<p className="sr-only" role="status" aria-live="polite">Clue {latestClue.seq}: {latestClue.answer}. {latestClue.candidateCount} candidates remain after hard clues.</p>}<div className="tabbar">{(state.route||state.bilt?['Map','Clues','Replay','Players']:isHider?['Hider feed','Map','Clues','Replay','Players']:['Questions','Map','Clues','Replay','Players']).map(item=><button className={activeTab===item?'active':''} onClick={()=>setTab(item)} key={item}>{item}{item==='Clues'&&clues.length>0&&<i>{clues.length}</i>}</button>)}</div>
     {activeTab==='Players'&&<div className="player-list">{state.players.map(player=><div className="player" key={player.id}><span className="player-avatar purple">{player.name[0]}</span><span><b>{player.name}{player.host?' · host':''}</b><small>{player.departed?'left room':player.role}{player.id===state.me.id?' · you':''} · {player.departed?'departed':player.connected?'present':'reconnecting'}</small></span><i className={player.connected?'online':'offline-dot'}/></div>)}</div>}
    {activeTab==='Map'&&<div className="side-content">
     <div className="candidate-card"><div className="candidate-number">{visibleCandidates.length}</div><div><small>VISIBLE CANDIDATES</small><span>{state.remaining.length} satisfy hard clues · {manualOut.size} manually excluded</span></div></div>
     <p>{isHider?'Seekers share one map. Their candidate count and question history are visible to you.':state.city?'Highlighted pins show possible stations.':'Green rings show surviving possible 500 m hiding zones. Purple areas are your reversible guesses.'}</p>
    </div>}
     {activeTab==='Questions'&&!state.route&&!isHider&&<div className="side-content">
     <div className="candidate-card"><div className="candidate-number">{visibleCandidates.length}</div><div><small>VISIBLE CANDIDATES</small><span>{state.remaining.length} after authoritative clues</span></div></div>
     <div className="question-intro"><b>Ask a clue</b><p>Choose what you want to know. The answer automatically narrows the map.</p></div>
     <div className="question-presets">{(['radar','direction','transit'] as const).map(family=><button aria-pressed={questionFamily===family} className={questionFamily===family?'selected':''} onClick={()=>setQuestionFamily(family)} key={family}><b>{family==='radar'?'Radar':family==='direction'?'Direction':'Transit'}</b><small>{family==='radar'?'How close?':family==='direction'?'Which way?':'Which train line?'}</small></button>)}</div>
     {questionFamily!=='transit'&&<><label className="field-label" htmlFor="question-reference">REFERENCE STATION</label><div className="select-wrap"><select id="question-reference" value={referenceId} onChange={event=>setTarget(event.target.value)}>{state.stations.map(station=><option value={station.id} key={station.id}>{station.name}</option>)}</select></div><button className="secondary-button checkin-button" onClick={()=>command('checkin',{station:referenceId})}><MapPin size={14}/>{checkedIn?`CHECKED IN · ${referenceStation?.name}`:'CHECK IN AT REFERENCE'}</button><p className="status-copy">{checkedIn?'Ready: check-in is a simulated station reference; it does not reveal whether the hider is here.':'Status: check in at this reference station before asking Radar or Direction.'}</p></>}
     {questionFamily==='radar'&&<><label className="field-label" htmlFor="radar-range">PRESET DISTANCE</label><div className="select-wrap"><select id="radar-range" value={range} onChange={event=>setRange(event.target.value)}><option value="500">500 meters</option><option value="1000">1 kilometer</option><option value="2000">2 kilometers</option><option value="5000">5 kilometers</option></select></div><p className="question-wording">“Is the hiding point within {Number(range)>=1000?`${Number(range)/1000} km`:`${range} m`} of {referenceStation?.name}?”</p></>}
     {questionFamily==='direction'&&<><label className="field-label" htmlFor="direction">DIRECTION</label><div className="select-wrap"><select id="direction" value={direction} onChange={event=>setDirection(event.target.value)}>{['north','south','east','west'].map(value=><option key={value} value={value}>{value[0].toUpperCase()+value.slice(1)}</option>)}</select></div><p className="question-wording">“Is the hiding point {direction} of {referenceStation?.name}?” An exact boundary is answered No.</p></>}
     {questionFamily==='transit'&&<><label className="field-label" htmlFor="service-line">MTA SERVICE</label><div className="select-wrap"><select id="service-line" value={route||routeOptions[0]||''} onChange={event=>setRoute(event.target.value)}>{routeOptions.map(value=><option key={value} value={value}>{value} train/service</option>)}</select></div><p className="question-wording">“Does the hiding station complex serve {route||routeOptions[0]}?” Server checks the official complex service list.</p></>}
     <div className="question-status"><b>STATUS</b><span>{state.phase!=='seeking'?'Questions unlock during Seeking.':state.city?.challenge?'Complete the active curse to ask questions.':!state.city&&questionCount>=8?'Eight-question round limit reached.':!state.city&&jammed?'Signal Jam blocks questions.':!state.city&&cooling?'Shared cooldown active.':needsCheckIn?'Check in at the selected reference first.':'Ready · server will answer and update the map.'}</span></div>
     <button className="primary-button ask-button" disabled={!canAsk||questionFamily==='transit'&&!routeOptions.length} onClick={askQuestion}><Radio size={15}/>{!state.city&&questionCount>=8?'QUESTION LIMIT REACHED':!state.city&&jammed?'SIGNAL JAM ACTIVE':!state.city&&cooling?'TEAM COOLDOWN':needsCheckIn?'CHECK IN TO ASK':`ASK ${questionFamily.toUpperCase()} QUESTION`}<span>↗</span></button>
     {latestClue&&<section className="latest-clue" aria-labelledby="latest-clue-title"><h3 id="latest-clue-title">Latest answer</h3><p>{latestClue.answer}</p>{latestClue.candidateCount!==undefined&&<p><strong>{latestClue.candidateCount}</strong> possible stations after clues</p>}</section>}
      <div className="question-history"><div className="section-title"><span>RECENT CLUES</span><span>{questionCount}{state.city?'':'/8'}</span></div>{clues.slice().reverse().slice(0,4).map(clue=><div className="clue-entry" key={clue.seq}><b>#{clue.seq} · {(clue.family||clue.type).toUpperCase()}</b><p>{clue.answer}</p><small>{clue.candidateCount??'?'} stations survive hard clues</small></div>)}</div>
    </div>}
     {activeTab==='Hider feed'&&!state.route&&isHider&&<div className="side-content">
     <div className="hider-auto-answer"><Radio size={18}/><div><b>Questions are answered automatically</b><p>The server checks your locked station against the official station dataset. You do not submit answers, so clues stay correct and seekers cannot be misled.</p></div></div>
     <div className="candidate-card"><div className="candidate-number">{visibleCandidates.length}</div><div><small>SEEKER CANDIDATES</small><span>Shared hard clues · your target stays private</span></div></div>
     <div className="section-title"><span>QUESTIONS & SERVER ANSWERS</span><span>{questionCount}</span></div>
     {clues.length?clues.slice().reverse().map(clue=><div className="clue-entry hider-clue" key={clue.seq}><b>#{clue.seq} · {clue.by} asked {(clue.family||clue.type).toUpperCase()}</b><p>{clue.answer}</p><small>Automatically checked · {clue.candidateCount??'?'} candidates remain</small></div>):<p>No questions yet. This panel will show each question and the authoritative answer.</p>}
     {!state.city&&state.hand?.length? <div className="endgame-controls"><div className="section-title">YOUR HAND</div>{state.hand.map(card=><button className="secondary-button card-action" key={card} onClick={()=>command('play-card',{card})}>{card} · block questions</button>)}</div>:null}
    </div>}
     {activeTab==='Clues'&&<div className="player-list clue-list"><div className="section-title"><span>ORDERED ROOM EVENT HISTORY</span><span>SEQ {state.seq}</span></div>{state.events.slice().reverse().map(event=><div className="clue-entry" key={event.seq}><b>#{event.seq} · {event.by} · {event.type.replace(/_/g,' ')}</b>{event.answer&&<p>{event.answer}</p>}{event.candidateCount!==undefined&&<small>{event.candidateCount} hard candidates after answer</small>}</div>)}</div>}
      {activeTab==='Replay'&&<Replay events={state.events} round={state.roundNumber} datasetVersion={state.dataset.version} stations={state.stations}/>}
    {state.phase==='lobby'&&<div className="side-content"><p>Share room code <b>{state.code}</b>. Host starts when at least two players join.</p>{state.players.length>=2&&<button className="primary-button" onClick={()=>command('start')}>START ROUND</button>}</div>}
    {!state.bilt&&!state.route&&!state.city&&state.phase==='seeking'&&isHider&&activeTab!=='Hider feed'&&<div className="side-content endgame-controls"><div className="section-title">YOUR HAND · {state.hand?.length||0}/3</div>{(state.hand||[]).map(card=><button className="secondary-button card-action" key={card} onClick={()=>command('play-card',{card})}>{card} · block questions</button>)}</div>}
     <div className="safety-note"><Shield size={14}/><span>{connected?'Simulated gameplay. Never play near tracks, traffic, or while moving.':'Reconnecting — actions are paused; showing your last valid room state.'}</span></div>
   </aside>
  </section>
  <footer className="bottom-bar"><div><span className="connected-dot"/> {hostedMode?'ONLINE ROOM':'LOCAL ROOM'} · UPDATE {state.seq}</div><span>{targetStation&&isHider?`HIDDEN: ${targetStation.name}`:'OUT OF SIGHT'}</span></footer>
 </main>
}

function Spectator({invite}:{invite:string}){
 const [snapshot,setSnapshot]=useState<SpectatorSnapshot|null>(null)
 const [error,setError]=useState('')
  useEffect(()=>{let active=true;const poll=async()=>{try{const data=await apiRequest<SpectatorSnapshot>(`/spectators/${invite}`);if(active){setSnapshot(data);setError('')}}catch(e){if(active)setError(e instanceof Error?e.message:'Invalid spectator invitation')}};void poll();const timer=window.setInterval(poll,1500);return()=>{active=false;window.clearInterval(timer)}},[invite])
 const room=snapshot?.state
 return <main className="app-shell"><header className="topbar"><a className="brand"><span className="brand-mark"><Eye size={19}/></span>OUT OF <b>SIGHT</b></a><span className="room-pill">SPECTATOR · READ ONLY</span></header><section className="lobby"><div className="eyebrow">OBSERVING {room?`ROOM ${room.code}`:'ROOM'}</div><h1>Observe the game.</h1><p>You are an invited spectator. This view is read-only; hidden locations, player hands and capture credentials are never shared.</p>{error&&<p role="alert">{error}</p>}{room&&<><h2>{room.phase.toUpperCase()}</h2><p>{room.deadline?`Round timer · ${Math.max(0,Math.ceil((room.deadline-Date.now())/1000))}s remaining`:''} · {room.candidates} candidates</p><h3>Public clues</h3>{room.clues.map(clue=><article key={clue.seq}><b>{clue.by}</b><p>{clue.answer}</p><small>{clue.candidateCount} candidates</small></article>)}{room.results&&<><h3>Public result · {room.results.outcome}</h3>{room.results.target&&<p>Revealed station: {room.stations.find(s=>s.id===room.results?.target)?.name||'Unavailable'}</p>}{room.results.voidReason&&<p>{room.results.voidReason}</p>}</>}</>}</section></main>
}

function Practice({onExit,sessionToken}:{onExit:()=>void;sessionToken:string}){
 const [step,setStep]=useState(0)
 const [marked,setMarked]=useState(false),[room,setRoom]=useState<{code:string;state:State;scenario:{target:string;reference:string}}|null>(null),[error,setError]=useState('')
  async function start(){const data=await apiRequest<{code:string;state:State;scenario:{target:string;reference:string}}>('/practice','POST',{}, {'x-session-token':sessionToken});setRoom(data);setStep(0);setMarked(false);setError('')}
 useEffect(()=>{void start().catch(e=>setError(e instanceof Error?e.message:'Could not start practice'))},[sessionToken])
  async function command(type:string,payload:Record<string,unknown>={}){if(!room)throw new Error('Practice room is still starting');const data=await apiRequest<{state:State}>(`/rooms/${room.code}/command`,'POST',{id:crypto.randomUUID(),type,payload},{'x-session-token':sessionToken});setRoom(current=>current?{...current,state:data.state}:current)}
 const steps=[
  {title:'A simulated seeker sends a radar clue',detail:`${room?.state.clues[room.state.clues.length-1]?.answer||'Ask the local authority a radar question to receive a validated clue.'}`,action:'ASK RADAR'},
  {title:'Mark an area to narrow your search',detail:'Submit a polygon to the local authority; its normal seeker/phase/geometry validation applies.',action:'MARK AREA'},
  {title:'Undo your manual area',detail:'Undo the validated manual deduction through the room command engine.',action:'UNDO AREA'},
  {title:'Make the correct station guess',detail:'Check in at and guess the scripted target using regular validated commands.',action:'GUESS TARGET'},
  {title:'Capture confirmed · Practice complete',detail:'You completed the guided scenario. No room, standings, or multiplayer scores were changed.',action:'RESTART PRACTICE'},
 ]
 async function issueCommand(){
  try{
   if(step===0){await command('checkin',{station:room!.scenario.reference});await command('radar',{station:room!.scenario.reference,km:2})}
   if(step===1){const target=room!.state.stations.find(s=>s.id===room!.scenario.target)!;await command('lasso',{coordinates:[[target.lon-.002,target.lat-.002],[target.lon+.002,target.lat-.002],[target.lon+.002,target.lat+.002],[target.lon-.002,target.lat+.002]]});setMarked(true)}
   if(step===2&&marked){await command('undo');setMarked(false)}
    if(step===3){await command('checkin',{station:room!.scenario.target});await command('guess',{station:room!.scenario.target});const data=await apiRequest<{state:State}>('/practice/capture','POST',{code:room!.code},{'x-session-token':sessionToken});setRoom(current=>current?{...current,state:data.state}:current)}
   if(step===4){await start();return}
   setStep(value=>value+1);setError('')
  }catch(e){setError(e instanceof Error?e.message:'Practice command rejected')}
 }
 return <main className="app-shell"><header className="topbar"><a className="brand" onClick={onExit}><span className="brand-mark"><Eye size={19}/></span>OUT OF <b>SIGHT</b></a><span className="room-pill">OFFLINE · UNRANKED PRACTICE</span><button className="secondary-button" onClick={onExit}>HOME</button></header><section className="lobby"><div className="eyebrow">GUIDED PRACTICE · SIMULATED OPPONENT</div><h1>{steps[step].title}</h1><p>{steps[step].detail}</p>{marked&&<p role="status">Practice area marked · simulated only</p>}{error&&<p role="alert">{error}</p>}<button className="primary-button" disabled={!room} onClick={()=>void issueCommand()}>{steps[step].action}</button><p><small>Actions use the local authoritative room command validator. Practice does not appear in your rooms, standings, or multiplayer session.</small></p></section></main>
}
export default App
