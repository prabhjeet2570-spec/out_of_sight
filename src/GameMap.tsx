import { Fragment, useEffect, useState } from 'react'
import { Circle, CircleMarker, MapContainer, Polygon, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import { latLngBounds } from 'leaflet'
import type { LatLngTuple, LeafletMouseEvent } from 'leaflet'
import './GameMap.css'

export type MapStation={id:string;name:string;lat:number;lon:number;borough:string;services:string[]}
export type MapClue={seq:number;type:string;family?:string;referenceStation?:string;answer?:string;yes?:boolean;radiusMeters?:number;direction?:string;route?:string}
export type ManualArea={coordinates:number[][];stationIds:string[];by?:string|null;byId?:string|null;legacy?:boolean}
type Props={stationPins?:boolean;stations:MapStation[];remaining:string[];excluded:string[];target?:string;selectedStation?:string;revealTarget:boolean;clues:MapClue[];areas:ManualArea[];drawing:boolean;vertices:LatLngTuple[];onMapPoint:(point:LatLngTuple)=>void;onStationClick:(id:string)=>void;fitSignal:number}

function MapClickCapture({enabled,onPoint}:{enabled:boolean;onPoint:(p:LatLngTuple)=>void}){
 const map=useMapEvents({click:(event:LeafletMouseEvent)=>{if(enabled)onPoint([event.latlng.lat,event.latlng.lng])}})
 useEffect(()=>{
  const container=map.getContainer()
  container.setAttribute('aria-label','Subway station map')
  if(!enabled)return
  container.setAttribute('aria-describedby','map-draw-instructions')
  function addCenter(event:KeyboardEvent){
   if(event.target!==container||event.repeat||!['Enter',' '].includes(event.key))return
   event.preventDefault()
   const {lat,lng}=map.getCenter()
   onPoint([lat,lng])
  }
  container.addEventListener('keydown',addCenter)
  return ()=>{
   container.removeEventListener('keydown',addCenter)
   container.removeAttribute('aria-describedby')
  }
 },[enabled,map,onPoint])
 return null
}
function FitMap({stations,signal}:{stations:MapStation[];signal:number}){
 const map=useMap()
 useEffect(()=>{
  if(!stations.length)return
  const bounds=stations.map(s=>[s.lat,s.lon] as LatLngTuple)
  map.fitBounds(latLngBounds(bounds).pad(.035),{animate:false})
 },[map,signal])
 return null
}
function cluePolygon(clue:MapClue,stations:MapStation[]):LatLngTuple[]|null{
 if(!clue.direction||!clue.referenceStation)return null
 const ref=stations.find(s=>s.id===clue.referenceStation)
 if(!ref)return null
 const latitudes=stations.map(s=>s.lat),longitudes=stations.map(s=>s.lon)
 const minLat=Math.min(...latitudes)-.015,maxLat=Math.max(...latitudes)+.015,minLon=Math.min(...longitudes)-.02,maxLon=Math.max(...longitudes)+.02
 const direction=clue.yes?clue.direction:({north:'south',south:'north',east:'west',west:'east'} as Record<string,string>)[clue.direction]
 if(direction==='north')return [[ref.lat,minLon],[maxLat,minLon],[maxLat,maxLon],[ref.lat,maxLon]]
 if(direction==='south')return [[minLat,minLon],[ref.lat,minLon],[ref.lat,maxLon],[minLat,maxLon]]
 if(direction==='east')return [[minLat,ref.lon],[minLat,maxLon],[maxLat,maxLon],[maxLat,ref.lon]]
 if(direction==='west')return [[minLat,minLon],[minLat,ref.lon],[maxLat,ref.lon],[maxLat,minLon]]
 return null
}

export default function GameMap(props:Props){
 const [tilesFailed,setTilesFailed]=useState(false)
 const {stations,remaining,excluded,target,selectedStation,revealTarget,clues,areas,drawing,vertices,onMapPoint,onStationClick,fitSignal}=props
 const eligible=new Set(remaining),softExcluded=new Set(excluded),stationById=new Map(stations.map(s=>[s.id,s]))
 const bounds:LatLngTuple[]=[[40.57,-74.04],[40.91,-73.74]]
 return <div className={`leaflet-stage ${drawing?'is-drawing':''}`}>
   <MapContainer className="leaflet-map" bounds={bounds} zoomControl scrollWheelZoom doubleClickZoom touchZoom dragging keyboard>
    <TileLayer
      url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
     eventHandlers={{tileerror:()=>setTilesFailed(true),load:()=>setTilesFailed(false)}}
    />
   <FitMap stations={stations} signal={fitSignal}/><MapClickCapture enabled={drawing} onPoint={onMapPoint}/>
   {clues.map(clue=>{
    const ref=clue.referenceStation?stationById.get(clue.referenceStation):undefined
    if(clue.type==='RADAR'&&ref&&clue.radiusMeters)return <Circle key={`clue-${clue.seq}`} center={[ref.lat,ref.lon]} radius={clue.radiusMeters} pathOptions={{color:clue.yes?'#c4f36b':'#62c8eb',weight:2,dashArray:clue.yes?undefined:'6 6',fill:!!clue.yes,fillColor:clue.yes?'#c4f36b':'#62c8eb',fillOpacity:.09,opacity:.75}} interactive={false}/>
    if(clue.type==='DIRECTION'){const polygon=cluePolygon(clue,stations);if(polygon)return <Polygon key={`clue-${clue.seq}`} positions={polygon} pathOptions={{color:'#58c4e8',weight:1.5,dashArray:'5 5',fillColor:'#58c4e8',fillOpacity:.08}} interactive={false}/>}
    return null
   })}
   {stations.map(station=>{
    const can=eligible.has(station.id)&&!softExcluded.has(station.id),revealed=revealTarget&&target===station.id,manuallyOut=softExcluded.has(station.id),selected=selectedStation===station.id
    return <Fragment key={station.id}>
     {can&&!props.stationPins&&<Circle center={[station.lat,station.lon]} radius={500} pathOptions={{color:selected?'#62c8eb':'#c4f36b',weight:selected?2:.65,opacity:selected ? .9 : .42,fillColor:'#c4f36b',fillOpacity:.018}} interactive={false}/>}
     <CircleMarker center={[station.lat,station.lon]} radius={revealed?8:selected?6:manuallyOut?5:can?4:2.8} bubblingMouseEvents={false} pathOptions={{color:revealed||selected?'#fff':manuallyOut?'#d58df2':can?'#d5f69e':'#79848a',weight:revealed||selected?3:1,fillColor:revealed?'#ffb86b':selected?'#62c8eb':manuallyOut?'#9f69b7':can?'#c4f36b':'#6f7a80',fillOpacity:(can||revealed||manuallyOut||selected)?0.95:0.35}} eventHandlers={{click:()=>{if(!drawing)onStationClick(station.id)}}}>
      <Tooltip direction="top">{station.name} · {station.services.join(' ')}</Tooltip>
     </CircleMarker>
    </Fragment>
   })}
   {areas.filter(area=>area.coordinates.length>=3).map((area,index)=><Polygon key={`area-${index}`} positions={area.coordinates.map(([lon,lat])=>[lat,lon] as LatLngTuple)} pathOptions={{color:'#d58df2',weight:2,dashArray:'6 4',fillColor:'#a655c0',fillOpacity:.14}}/> )}
   {vertices.length>=3&&<Polygon positions={vertices} pathOptions={{color:'#e2a4ff',weight:2,dashArray:'5 4',fillColor:'#bd65db',fillOpacity:.18}} interactive={false}/>}
   {vertices.length===2&&<Polyline positions={vertices} pathOptions={{color:'#e2a4ff',weight:2,dashArray:'5 4'}} interactive={false}/>}
   {vertices.map((point,i)=><CircleMarker key={`vertex-${i}`} center={point} radius={4} pathOptions={{color:'#fff',weight:1,fillColor:'#d58df2',fillOpacity:1}} interactive={false}/>)}
   </MapContainer>
   {tilesFailed&&<div className="map-offline-note" role="status">Basemap unavailable · showing station overlays</div>}
   <div className="map-overlay-legend" aria-label="Map legend"><span><i className="legend-dot active" aria-hidden="true"/> Possible station</span><span><i className="legend-dot clue" aria-hidden="true"/> Clue boundary</span><span><i className="legend-dot manual" aria-hidden="true"/> Area set aside</span></div>
   {drawing&&<><span className="map-draw-center" aria-hidden="true">+</span><div className="map-draw-hint" id="map-draw-instructions">Tap 3 or more corners. With the map focused, use arrow keys to move and Enter to add a corner at the crosshair.</div></>}
 </div>
}
