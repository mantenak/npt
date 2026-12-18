/* Catalog-backed route proposal and nearby campground editor. */
(()=>{'use strict';
let C=window.NptPlannerCore;
const $=(s,r=document)=>r.querySelector(s);
let coreLoading=null;
async function ensurePlannerCore(){
 const valid=api=>api&&['chooseParks','miles','point','fit','buildTrip','fromTrip','parkName','hookups'].every(k=>typeof api[k]==='function');
 if(valid(window.NptPlannerCore)){C=window.NptPlannerCore;return C;}
 if(!coreLoading)coreLoading=new Promise((resolve,reject)=>{
  const script=document.createElement('script');script.src='./planner-core.js?v=core-recovery-32';
  script.onload=()=>valid(window.NptPlannerCore)?resolve(window.NptPlannerCore):reject(Error('Planner calculations did not initialize. Please refresh and retry.'));
  script.onerror=()=>{script.remove();reject(Error('Unable to load planner calculations. Check your connection and retry.'));};
  document.head.append(script);
 }).finally(()=>{coreLoading=null;});
 C=await coreLoading;return C;
}
let root,body,status,map,layer,model=null,editing=null,busy=false,dirty=false,op=0,originFocus,geometry=null,parameterPanelOpen=false,editorResize;
let planningBaseline=null;
function planningSnapshot(m){
 const b=m.basics,places=[...requiredRegions(b).map(s=>({key:'state:'+s.code,name:s.name})),...requiredParks(b).map(p=>({key:'park:'+(p.id||p.name),name:p.name}))].sort((a,b)=>a.key.localeCompare(b.key));
 const loc=x=>({name:x?.name||'',point:x?.point||null});
 return {days:b.days,places,start:loc(b.start),end:loc(b.end),vehicle:{type:b.vehicle?.type||'car',length:b.vehicle?.rvLength??null},hours:b.hours??null,distance:b.distance??null,date:b.date||'',budget:b.budget??null,pets:b.pets||'',safety:!!b.safetyReview,stops:m.stops.map(s=>({name:s.park?.name||'',camp:s.campground?.name||'',nights:s.nights,activities:(s.activities||[]).map(a=>a.name),draft:!!s.draft}))};
}
function planningChanges(before,after){
 const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),out=[];
 const add=(label,detail,full)=>out.push({label,detail,full});
 if(before.days!==after.days)add('Duration',before.days+' → '+after.days+' days',true);
 const added=after.places.filter(p=>!before.places.some(q=>q.key===p.key)),removed=before.places.filter(p=>!after.places.some(q=>q.key===p.key));
 if(added.length||removed.length)add('Required destinations',[added.length?'Added: '+added.map(p=>p.name).join(', '):'',removed.length?'Removed: '+removed.map(p=>p.name).join(', '):''].filter(Boolean).join(' · '),true);
 for(const [key,label] of [['start','Starting point'],['end','Ending point']])if(!equal(before[key],after[key]))add(label,before[key].name+' → '+after[key].name,true);
 if(!equal(before.vehicle,after.vehicle))add('Vehicle','Type or equipment length changed',true);
 if(before.hours!==after.hours||before.distance!==after.distance)add('Driving preferences','Hours or mileage changed',true);
 if(before.date!==after.date)add('Departure date',(before.date||'Not set')+' → '+(after.date||'Not set'),false);
 if(before.budget!==after.budget||before.pets!==after.pets||before.safety!==after.safety)add('Advanced preferences','Budget, pets or safety changed',false);
 if(!equal(before.stops,after.stops))add('Itinerary edits','Stops, campgrounds, nights or activities changed',false);
 return out;
}
const db=()=>window.nptCloud.db;
function el(tag,text,attrs={}){const e=document.createElement(tag);if(text!=null)e.textContent=text;for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);return e;}
function btn(text,fn,primary=false){const e=el('button',text,{type:'button',class:'btn'+(primary?' primary':'')});e.onclick=fn;return e;}
function safeURL(url){try{const u=new URL(url);return u.protocol==='https:'?u.href:null;}catch{return null;}}
function link(text,url){const u=safeURL(url);return u?el('a',text,{href:u,target:'_blank',rel:'noopener noreferrer'}):el('span','Official link unavailable');}
function mapPlaceUrl(place){const lat=Number(place?.latitude),lon=Number(place?.longitude),coords=Number.isFinite(lat)&&Number.isFinite(lon)?`${lat.toFixed(6)},${lon.toFixed(6)}`:'';const query=[place?.name,place?.region||place?.location||place?.park,coords].filter(Boolean).join(' ');return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(query);}
function placeDetailsUrl(place){const url=place?.official_url||place?.reservation_url;return url&&!/openstreetmap\.org/i.test(url)?url:mapPlaceUrl(place);}
function say(text){if(status){status.textContent=text;status.hidden=!text;}if(busy&&text){for(const node of root?.querySelectorAll('[data-np-progress]:not([hidden]) [data-np-progress-text]')||[])node.textContent=text;}}
async function query(q){const {data,error}=await q;if(error)throw Error(error.message);return data||[];}
function lock(value){busy=value;root?.querySelectorAll('button,input,select,textarea').forEach(b=>b.disabled=value||b.dataset.boundary==='true');}
async function run(fn){if(busy)return;lock(true);try{await ensurePlannerCore();await fn();}catch(e){say(e.message||'Something went wrong. Please try again.');status?.scrollIntoView({block:'center',behavior:'smooth'});}finally{lock(false);}}
function close(force=false){if(busy&&!force)return;if(dirty&&!confirm('Discard your unsaved itinerary changes?'))return;op++;editorResize?.disconnect();map?.remove();map=null;const sharing=document.querySelector('#ownerShare');if(sharing){document.querySelector('#viewer')?.append(sharing);sharing.style.display='none';}root?.remove();root=null;document.body.style.overflow='';originFocus?.focus();}
window.closeNptPlanner=()=>close(true);
function shell(title){editorResize?.disconnect();if(root){map?.remove();map=null;root.remove();}originFocus=document.activeElement;root=el('section',null,{class:'npt-planner','role':'dialog','aria-modal':'true','aria-label':title});const h=el('header',null,{class:'np-head'});const brand=el('div',null,{class:'np-editor-brand'});brand.append(el('img',null,{src:'./npt-logo.webp',alt:'National Park Trip logo',width:68,height:68}),el('div','National Park Trip',{class:'np-editor-brand-name'}),el('h2',title));h.append(brand,btn('Close',close));body=el('div',null,{class:'np-wrap'});status=el('p','',{class:'np-status',role:'status','aria-live':'polite'});root.append(h,body);document.body.append(root);document.body.style.overflow='hidden';root.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();close();}if(e.key==='Tab'){const fs=[...root.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,a[href]')].filter(x=>x.offsetParent!==null);if(e.shiftKey&&document.activeElement===fs[0]){e.preventDefault();fs.at(-1)?.focus();}else if(!e.shiftKey&&document.activeElement===fs.at(-1)){e.preventDefault();fs[0]?.focus();}}});h.querySelector('button').focus();}
function field(text,input){const l=el('label',null,{class:'np-field'});l.append(el('span',text),input);return l;}
function input(type,value,attrs={}){const e=el('input',null,{type,...attrs});e.value=value??'';return e;}
function select(options,value){const e=el('select');options.forEach(([v,n])=>e.append(el('option',n,{value:v})));e.value=value;return e;}
const mapFailures=new Map(),mapRequests=new Map(),mapResults=new Map();
async function json(url){
 const host=new URL(url).hostname,now=Date.now(),cached=mapResults.get(url);
 if(cached&&cached.until>now)return cached.data;
 if(mapRequests.has(url))return mapRequests.get(url);
 if((mapFailures.get(host)||0)>now)throw Error('Map service temporarily unavailable; using alternatives.');
 const task=(async()=>{try{const r=await fetch(url,{signal:AbortSignal.timeout(9000)});if(!r.ok){if(r.status===429||r.status>=500)mapFailures.set(host,Date.now()+30000);throw Error('Online map service unavailable');}const data=await r.json();if(mapResults.size>=250)mapResults.delete(mapResults.keys().next().value);mapResults.set(url,{data,until:Date.now()+120000});return data;}catch(e){if(e.name==='TimeoutError'||e.name==='TypeError')mapFailures.set(host,Date.now()+30000);throw e;}finally{mapRequests.delete(url);}})();
 mapRequests.set(url,task);return task;
}
let censusSequence=0;
function censusAddress(term){return new Promise((resolve,reject)=>{const callback='nptAddress'+(++censusSequence),script=document.createElement('script');let timer;const clean=()=>{clearTimeout(timer);script.remove();delete window[callback];};window[callback]=data=>{clean();resolve((data.result?.addressMatches||[]).map(x=>({name:x.matchedAddress,point:[x.coordinates.y,x.coordinates.x],accuracy:'Address range match · check the pin'})));};script.onerror=()=>{clean();reject(Error('Address service unavailable'));};timer=setTimeout(()=>{clean();reject(Error('Address search timed out'));},12000);script.src='https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=jsonp&callback='+callback+'&address='+encodeURIComponent(term);document.head.append(script);});}
async function findLocations(term){
 const isAddress=/^\d+[A-Za-z-]*\s+\S+/.test(term);
 const jobs=[json('https://photon.komoot.io/api/?limit=12&lang=en&q='+encodeURIComponent(term)).then(d=>(d.features||[]).filter(f=>['US','CA'].includes(String(f.properties.countrycode).toUpperCase())).map(f=>{const p=f.properties,street=[p.housenumber,p.street].filter(Boolean).join(' ');return {name:[street,p.name,p.city||p.town||p.village,p.state,p.postcode,p.country].filter((x,i,a)=>x&&a.indexOf(x)===i).join(', '),point:[f.geometry.coordinates[1],f.geometry.coordinates[0]],accuracy:p.housenumber?'Mapped address':isAddress?'Area or street match — not an exact address':'Place match'};}))];
 if(isAddress)jobs.unshift(censusAddress(term));const settled=await Promise.allSettled(jobs);const items=settled.flatMap(r=>r.status==='fulfilled'?r.value:[]).filter(x=>x.point.every(Number.isFinite));return {items:items.filter((x,i,a)=>!a.slice(0,i).some(y=>y.name===x.name&&C.miles(x.point,y.point)<.05)),failed:settled.some(r=>r.status==='rejected')};
}
function locationField(title,initial=null){
 const box=el('div'),q=input('search','',{placeholder:'Street address, city, state and ZIP','aria-label':title}),results=el('div',null,{class:'np-location-results',role:'status'});let chosen=initial?{name:initial.name,point:initial.point}:null,pinMap=null,pin=null;if(chosen)q.value=chosen.name;
 const selectLocation=x=>{chosen={name:x.name,point:x.point};q.value=x.name;results.replaceChildren(el('small','Location selected · '+x.accuracy));if(pinMap){pinMap.setView(x.point,16);pin?.remove();pin=window.L.marker(x.point).addTo(pinMap);}};
 const go=btn('Find location',()=>run(async()=>{const term=q.value.trim();if(term.length<2)throw Error('Enter a street address with city/state or ZIP.');results.textContent='Finding locations…';const {items,failed}=await findLocations(term);results.replaceChildren();for(const x of items)results.append(btn(x.name+' · '+x.accuracy,()=>selectLocation(x)));if(!items.length)results.textContent=failed?'Search service unavailable. Try again or choose a point on the map.':'No address match. Add city/state and ZIP, or choose a point on the map.';}));
 const choosePin=btn('Choose / adjust map pin',()=>run(async()=>{if(pinMap){pinMap.invalidateSize();return;}const L=await leaflet(),host=el('div',null,{'aria-label':'Choose location on map'});host.style.cssText='height:300px;margin-top:12px';box.append(el('small','Zoom in and click your driveway or entrance. The address text above becomes its label.'),host);pinMap=L.map(host).setView(chosen?.point||[39.5,-98.35],chosen?16:4);L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap contributors',maxZoom:19}).addTo(pinMap);if(chosen)pin=L.marker(chosen.point).addTo(pinMap);pinMap.on('click',e=>selectLocation({name:q.value.trim()||'Selected map location',point:[e.latlng.lat,e.latlng.lng],accuracy:'User-selected map pin'}));}));
 q.oninput=()=>{chosen=null;results.replaceChildren();};q.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();go.click();}};box.append(field(title,q),go,choosePin,results);return {box,get:()=>chosen};
}
const campgroundCache=new Map();
function mapCampgroundRows(features,point,radius){
 return (features||[]).filter(f=>{const p=f.properties;return p.name&&p.osm_key==='tourism'&&['camp_site','caravan_site'].includes(p.osm_value)&&!/^[0-9]+$|day camp|defunct|youth|scout|cyclists only|vendor campground/i.test(p.name)&&!['private','no'].includes(p.extra?.access);}).map(f=>{const t=f.properties,extra=t.extra||{},type={N:'node',W:'way',R:'relation'}[t.osm_type],flag=(...keys)=>keys.some(k=>['yes','true','designated','available'].includes(String(extra[k]||'').toLowerCase()))?true:keys.some(k=>String(extra[k]||'').toLowerCase()==='no')?false:null,website=extra.website||extra['contact:website']||null,brand=extra.brand||extra.operator||null,amenities=[];for(const [keys,label] of [[['electricity','power_supply'],'Electricity'],[['drinking_water','water'],'Drinking water'],[['toilets'],'Restrooms'],[['shower'],'Showers'],[['sanitary_dump_station','sewage_dump_station'],'Dump station'],[['internet_access'],'Wi-Fi']])if(flag(...keys)===true)amenities.push(label);return {id:null,name:t.name,latitude:f.geometry.coordinates[1],longitude:f.geometry.coordinates[0],region:[t.city||t.town,t.state].filter(Boolean).join(', '),operator:brand,rv_allowed:String(extra.motorhome||'').toLowerCase()==='no'?false:String(extra.motorhome||'').toLowerCase()==='yes'?true:null,trailer_allowed:String(extra.caravans||'').toLowerCase()==='no'?false:String(extra.caravans||'').toLowerCase()==='yes'?true:null,electric_hookups:flag('electricity','power_supply'),water_hookups:flag('drinking_water','water'),sewer_hookups:flag('sewer','sewer_connection'),official_url:website,phone:extra.phone||extra['contact:phone']||null,metadata:{source:'OpenStreetMap',source_url:type?'https://www.openstreetmap.org/'+type+'/'+t.osm_id:null,osm_id:t.osm_type+'/'+t.osm_id,brand:extra.brand||null,amenities,capacity:extra.capacity||null,maxstay:extra.maxstay||null,opening_hours:extra.opening_hours||null,website,phone:extra.phone||extra['contact:phone']||null},reservation_notes:'Listing details are from OpenStreetMap when available. Confirm site dimensions, hookups, opening dates and availability with the operator.'};}).filter(c=>Number.isFinite(c.latitude)&&Number.isFinite(c.longitude)&&C.miles(point,C.point(c))<=radius).sort((a,b)=>C.miles(point,C.point(a))-C.miles(point,C.point(b)));
}
async function mappedCampgrounds(point,radius){
 const center=point.map(n=>Number(n.toFixed(2))),key=point.join(',')+':'+radius;if(campgroundCache.has(key))return campgroundCache.get(key);
 let rows=[];try{const data=await json('https://photon.komoot.io/reverse?lat='+center[0]+'&lon='+center[1]+'&radius='+(radius*1.609344+1.6)+'&limit=100&osm_tag=tourism:camp_site&osm_tag=tourism:caravan_site');rows=mapCampgroundRows(data.features,point,radius);}catch{}
 if(!rows.length){
  const q='[out:json][timeout:15];nwr["tourism"~"^(camp_site|caravan_site)$"]["name"](around:'+Math.round(radius*1609.344)+','+point.join(',')+');out center 150;';
  for(const endpoint of ['https://overpass-api.de/api/interpreter','https://overpass.kumi.systems/api/interpreter']){
   try{const data=await json(endpoint+'?data='+encodeURIComponent(q));const features=(data.elements||[]).map(e=>({properties:{name:e.tags?.name,osm_key:'tourism',osm_value:e.tags?.tourism,osm_type:({node:'N',way:'W',relation:'R'})[e.type],osm_id:e.id,extra:e.tags||{},city:e.tags?.['addr:city'],state:e.tags?.['addr:state']},geometry:{coordinates:[e.lon??e.center?.lon,e.lat??e.center?.lat]}}));rows=mapCampgroundRows(features,point,radius);if(rows.length)break;}catch{}
  }
 }
 if(rows.length)campgroundCache.set(key,rows);return rows;
}
async function searchMappedCampgrounds(term,point,radius){
 const data=await json('https://photon.komoot.io/api/?q='+encodeURIComponent(term)+'&lat='+point[0].toFixed(3)+'&lon='+point[1].toFixed(3)+'&limit=60&osm_tag=tourism:camp_site&osm_tag=tourism:caravan_site');return mapCampgroundRows(data.features,point,radius);
}
const parkDesignations=['national_park','national_park_canada','state_park'];
function parkPriority(p){const m=p?.metadata||{};return p?.designation==='national_park'||p?.designation==='national_park_canada'?1:({P2:2,P3:3,P4:4,P5:5}[m.priority_tier]|| (mustSeeStatePark(p)?2:6));}
function compareParkPriority(a,b){
 const tier=parkPriority(a)-parkPriority(b);if(tier)return tier;
 const score=p=>{const v=p?.metadata?.priority_score;return v!=null&&v!==''&&Number.isFinite(Number(v))?Number(v):-Infinity;};
 const av=score(a),bv=score(b);if(av!==bv)return av>bv?-1:1;
 const rank=p=>{const v=Number(p?.metadata?.priority_rank_in_state);return v>0?v:Infinity;};
 if(a?.region===b?.region&&rank(a)!==rank(b))return rank(a)<rank(b)?-1:1;
 return 0;
}
function parkPriorityBonus(p){return (7-parkPriority(p))*90;}
function mustSeeStatePark(place){const m=place?.metadata||{};return place?.designation==='state_park'&&(m.must_see===true||m.trip_priority==='must_see'||m.priority==='must_see');}
function requiredParks(basics){return basics.requiredParks??(basics.destination?.park?[basics.destination.park]:[]);}
function sameRequiredPark(a,b){return !!a&&!!b&&((a.id&&b.id&&String(a.id)===String(b.id))||String(a.name||'').trim().toLowerCase()===String(b.name||'').trim().toLowerCase());}
function missingParks(basics,stops){return requiredParks(basics).filter(p=>!stops.some(s=>!s.draft&&!accommodationIssue(s,basics.vehicle)&&[s.park,...(s.groupedParks||[])].some(q=>sameRequiredPark(p,q))));}
function missingDestinations(basics,stops){return [...missingRegions(basics,stops),...missingParks(basics,stops)];}
function requiredRegions(basics){return basics.requiredRegions??(basics.destination?.code?[basics.destination]:[]);}
function missingRegions(basics,stops){return requiredRegions(basics).filter(region=>!stops.some(s=>!s.draft&&[s.park,...(s.groupedParks||[])].some(p=>p&&parkInState(p,region)&&(p.designation||C.parkName(p)))&&!accommodationIssue(s,basics.vehicle)));}
function parkInState(park,state){
 const codes=String(park.region||'').split(',').map(value=>value.trim().toUpperCase());
 return codes.includes(state.code.toUpperCase())||codes.includes(state.name.toUpperCase());
}
async function parksInState(state,nationalParks,includeProvisional=false){
 const lookup=()=>db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url,metadata')
  .not('latitude','is',null).not('longitude','is',null);
 const [local,national]=await Promise.all([
  query(lookup().eq('designation','state_park').or('region.eq.'+state.code+',region.eq.'+state.name).limit(1000)),
  nationalParks||query(lookup().eq('designation','national_park'))
 ]);
 return [...national.filter(park=>park.designation==='national_park'&&parkInState(park,state)),
  ...local.filter(park=>includeProvisional||park.metadata?.coverage_status!=='inventory_record_needs_agency_validation')];
}
function parkAttractions(){
 return db().from('npt_attractions').select('*,npt_parks!inner(name,designation,region)')
  .in('npt_parks.designation',parkDesignations)
  .or('source_key.eq.nps,source_key.eq.parks_canada,source_key.like.stateparks_agency_*')
  .not('latitude','is',null).not('longitude','is',null);
}
async function attractionCandidates(point,radius=50,term=''){
 const delta=radius/68,lonDelta=delta/Math.max(0.01,Math.cos(point[0]*Math.PI/180));
 let request=parkAttractions().gte('latitude',point[0]-delta).lte('latitude',point[0]+delta)
  .gte('longitude',point[1]-lonDelta).lte('longitude',point[1]+lonDelta);
 if(term)request=request.ilike('name','%'+term.replace(/[%_]/g,'')+'%');
 const rows=await query(request.order('name').limit(500));
 return rankAttractions(rows.filter(place=>C.miles(point,C.point(place))<=radius),term,point);
}
window.nptNearbyActivities=async (center,radius,term)=>{
 const places=await attractionCandidates(center,radius,term);
 return places.map(place=>({...place,miles:C.miles(center,C.point(place))})).sort((a,b)=>a.miles-b.miles);
};
window.openNptPlanner=async function(trip=null){
 if(!window.nptCloud?.signedIn()){window.startWizard();return;}
 try{await ensurePlannerCore();}catch(e){window.alert(e.message);return;}
 window.closeNptWalk?.();window.showHome?.();
 editing=trip;dirty=false;planningBaseline=null;model=trip?.preferences?.planner?JSON.parse(JSON.stringify(trip.preferences.planner)):trip?C.fromTrip(window.nptCloud.editorSource(trip)):null;geometry=null;op++;shell(trip?'Edit itinerary':'Plan a new trip');
 if(model){
  model.stops.filter(s=>!s.draft).forEach((s,i)=>{
   s.reservationId ||= trip.segments?.[i]?.reservationId||'stop-'+(trip.segments?.[i]?.sequence??i+1);
  });
  await render();return;
 }showForm();
};
function roadTripPlace(place){
 if(place.latitude==null||place.longitude==null)return false;
 const name=place.name||'';
 if(/\b(junior ranger|challenge|app|virtual|scavenger hunt|badge|webinar|volunteer|lesson plan|worksheet|podcast|online|fitness program|film screening|webcast|ranger program)\b/i.test(name))return false;
 if(place.metadata?.coverage_status==='inventory_record_needs_agency_validation')return false;
 if(['national_park','national_park_canada','state_park'].includes(place.designation))return true;
 if(/^(landmark|museum|viewpoint|attraction|monument|memorial|waterfall|peak|trailhead|castle|ruins|dam|gallery|lighthouse|archaeological_site)$/i.test(place.attraction_type||place.category||''))return true;
 return /\b(arch|falls|geyser|canyon|caverns?|caves?|summit|lakes?|beach|monument|memorial|hike|hiking|trails?|museum|overlook|viewpoint|trailhead|waterfall|lighthouse|visitor cent(?:er|re)|historic site|national monument|national memorial|scenic drive|observation deck|courthouse|battlefield|botanical garden)\b/i.test(name);
}
function attractionWords(value){
 return String(value||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
}
// Prefer catalog priorities when present, then shortlist recognizable park features.
function sightPriority(place){
 const text=place.name||'';
 if(place.metadata?.must_see===true||place.must_see===true)return 0;
 if(/\b(old faithful|grand prismatic spring|delicate arch|gateway arch(?: monument)?|half dome|yosemite falls|tunnel view|angels landing|the narrows|cadillac mountain|going.to.the.sun road|logan pass|lake louise|moraine lake|crater lake rim|sunrise point|sunset point|mather point|denali|mount rainier|hurricane ridge|mesa arch|badlands loop|giant forest|general sherman|crystal cave|custer state park wildlife loop)\b/i.test(text)&&
    !/\b(visitor center|shuttle|parking|campground|permit|webcam)\b/i.test(text))return 1;
 if(place.attraction_type==='landmark'||/\b(geyser|waterfall|falls|natural bridge|arch|overlook|viewpoint|scenic drive|caverns?|summit)\b/i.test(text))return 2;
 if(/\b(visitor center|picnic area|visitor contact|visitor centre)\b/i.test(text))return 5;
 return 3;
}
function visitMinutes(place){
 const value=Number(place.duration_minutes);
 return value>0&&Number.isFinite(value)?value:null;
}
async function parkSights(park,point){
 if(!park?.id)return attractionCandidates(point,25);
 const rows=await query(db().from('npt_attractions').select('*,npt_parks!inner(name,designation,region)').or('source_key.eq.nps,source_key.eq.parks_canada,source_key.like.stateparks_agency_*').eq('park_id',park.id).order('name').limit(1000));
 return rankAttractions(rows,'',point,true);
}
function rankAttractions(rows,term='',point=null,allowVerifiedUnmapped=false){
 const words=attractionWords(term),seen=new Set();
 const eligible=rows.filter(place=>{
  if(!roadTripPlace(place)&&!(allowVerifiedUnmapped&&place.source_verified_at&&String(place.source_key||'').startsWith('stateparks_agency_')&&place.metadata?.coordinate_status==='not_verified'&&place.official_url))return false;
  const title=attractionWords(place.name);
  if(!words.every(word=>title.includes(word)))return false;
  const key=[place.park_id||place.id,...title].join('|');
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
 function priority(place){
  if(words.length&&attractionWords(place.name).join(' ')===words.join(' '))return -1;
  return sightPriority(place);
 }
 return eligible.sort((a,b)=>priority(a)-priority(b)||(point?C.miles(point,C.point(a))-C.miles(point,C.point(b)):0)||a.name.localeCompare(b.name));
}
function destinationField(){
 const states='AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming'.split('|').map(x=>{const [code,name]=x.split(':');return {code,name};});
 const box=el('div'),q=input('search','',{placeholder:'Michigan, Glacier, Custer…',autocomplete:'off','aria-label':'Destination (optional)'}),results=el('div',null,{class:'np-location-results','aria-live':'polite'});let chosen=null,timer,request=0;
 const kind=select([['park','Park or state'],['attraction','Attraction'],['campground','Campground'],['site','Individual campsite']],'park');
 box.append(field('Build a trip around',kind),field('Find a place',q),el('small','Choose a state to prioritize its must-see state parks, or a specific park to anchor the trip around it.',{class:'np-muted'}),results);
 kind.onchange=()=>{q.value='';q.placeholder=kind.value==='site'?'Enter a site number':'Search by name';q.oninput();q.focus();};
 function option(value,label){results.append(btn(label,()=>{chosen=value;q.value=value.name;request++;results.replaceChildren(el('small','Destination selected'));}));}
 q.oninput=()=>{chosen=null;clearTimeout(timer);const token=++request,term=q.value.trim();results.replaceChildren();if(term.length<(kind.value==='site'?1:2))return;
 timer=setTimeout(async()=>{try{
  if(kind.value!=='park'){
   const type=kind.value;
   const table={site:'npt_campsites',campground:'npt_campgrounds',attraction:'npt_attractions'}[type];
   let search=db().from(table).select(type==='site'?'id,site_number,site_type,reservation_url,npt_campgrounds!inner(*)':'*');
   search=type==='site'?search.eq('site_number',term):search.ilike('name','%'+term.replace(/[%_]/g,'')+'%').not('latitude','is',null);
   let matches;
   if(type==='attraction'){
    const landmarkQuery=term.replace(/st\.?\s+louis\s+(?:gateway\s+)?arch/i,'Gateway Arch');
    const pattern='%'+landmarkQuery.replace(/[%_]/g,'')+'%';
    const mapped=tableName=>db().from(tableName).select('*').not('latitude','is',null).not('longitude','is',null);
    const [landmarks,parks,activities]=await Promise.all([
     query(parkAttractions().eq('attraction_type','landmark').ilike('name',pattern).order('name').limit(30)),
     query(mapped('npt_parks').in('designation',parkDesignations).ilike('name',pattern).order('name').limit(40)),
     query(parkAttractions().ilike('name',pattern).order('name').limit(80))
    ]);
    matches=rankAttractions([...landmarks,...parks,...activities],landmarkQuery).slice(0,15);
   }else matches=await query(search.limit(30));
   if(token!==request||!box.isConnected)return;
   for(const row of matches){
    const place=type==='site'?row.npt_campgrounds:row;
    if(place?.latitude==null||place.longitude==null)continue;
    const name=type==='site'?place.name+' · Site '+row.site_number:place.name;
    option({name,point:C.point(place),park:{id:null,name,latitude:place.latitude,longitude:place.longitude},type,place,site:type==='site'?{id:row.id,number:row.site_number,url:row.reservation_url}:null},[name,place.npt_parks?.name,place.region||place.npt_parks?.region||place.metadata?.region].filter(Boolean).join(' · '));
   }
   if(!results.children.length)results.textContent='No mapped matches. Try another search.';
   return;
  }
  const rows=await query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url,metadata').in('designation',['national_park','national_park_canada','state_park']).ilike('name','%'+term.replace(/[%_]/g,'')+'%').not('latitude','is',null).order('name').limit(12));
  if(token!==request||!box.isConnected)return;results.replaceChildren();
  states.filter(x=>x.name.toLowerCase().includes(term.toLowerCase())||x.code.toLowerCase()===term.toLowerCase()).forEach(x=>option(x,x.name+' · State'));
  rows.sort((a,b)=>Number(!mustSeeStatePark(a))-Number(!mustSeeStatePark(b))||Number(a.designation!=='state_park')-Number(b.designation!=='state_park')||a.name.localeCompare(b.name));
  rows.forEach(p=>option({name:p.name,point:C.point(p),park:p},p.name+' · '+(p.designation==='state_park'?'State park':'National park')+' · '+(p.region||'')));
  if(!results.children.length)results.textContent='No matching destination. Try another name.';
 }catch{if(token===request)results.textContent='Destination search unavailable. Try again.';}},250);};
 return {box,get:()=>chosen,hasText:()=>Boolean(q.value.trim())};
}

// Activity budgets are scoped to this proposal, not written to the catalog.
function suggestedParkNights(p,basics){
 if(p.ferryPark)return 2;
 const profile=basics.activityProfiles?.[p.id||p.name];
 return profile?.nights|| (parkPriority(p)===1?2:1);
}
async function loadActivityProfiles(parks,basics){
 const unique=[...new Map(parks.filter(p=>p.id).map(p=>[p.id,p])).values()];
 const profiles={},batchSize=20;
 for(let offset=0;offset<unique.length;offset+=batchSize){
  const batch=unique.slice(offset,offset+batchSize),rows=[];
  try{for(let page=0;page<10;page++){const part=await query(db().from('npt_attractions').select('*,npt_parks!inner(name,designation,region)').or('source_key.eq.nps,source_key.eq.parks_canada,source_key.like.stateparks_agency_*').in('park_id',batch.map(p=>p.id)).order('id').range(page*500,page*500+499));rows.push(...part);if(part.length<500)break;}}catch{continue;}
  for(const p of batch){
   const sights=rankAttractions(rows.filter(a=>a.park_id===p.id),'',C.point(p),true).filter(importantSight).slice(0,6);
   const schedule=activitySchedule({park:p,options:sights,activities:sights},Infinity,basics.pace);
   profiles[p.id]={nights:sights.length?schedule.nights:parkPriority(p)===1?2:1,sights,known:sights.length>0};
  }
 }
 basics.activityProfiles=profiles;
}
function planRegions(groups,basics,distance,tripType,explicit=[]){
 const notices=[],start=basics.start.point,end=basics.end.point;
 const budget=Math.max(25,distance),limit=Math.max(explicit.length,Math.min(12,Math.max(groups.length,Math.floor((basics.days-1)/2))));
 const point=p=>C.point(p),provisional=p=>p.metadata?.coverage_status==='inventory_record_needs_agency_validation';
 const eligible=p=>p.latitude!=null&&p.longitude!=null&&!roadInaccessiblePark(p)&&!/national park of american samoa|virgin islands national park/i.test(p.name)&&(!provisional(p)||/\bstate park\b/i.test(p.name)&&!/(addition|\binn\b|\btrail\b)/i.test(p.name));
 const pool=groups.map(g=>({...g,parks:g.parks.filter(eligible).filter(p=>tripType!=='state'||p.designation==='state_park')}));
 const all=[...new Map(pool.flatMap(g=>g.parks).map(p=>[p.id||p.name,p])).values()].filter(p=>parkPriority(p)===1||explicit.some(q=>sameRequiredPark(p,q))||parkPriority(p)<=3||!basics.activityProfiles||basics.activityProfiles[p.id||p.name]?.known);
 function ordered(list){const remaining=[...list],out=[];let current=start;while(remaining.length){remaining.sort((a,b)=>C.miles(current,point(a))-C.miles(current,point(b)));const p=remaining.shift();out.push(p);current=point(p);}return out;}
 const estimateCache=new Map();function estimate(list){const key=list.map(p=>String(p.id||p.name)).sort().join('|');if(estimateCache.has(key))return estimateCache.get(key);const route=[start,...ordered(list).map(point),end],legs=route.slice(1).map((p,i)=>C.miles(route[i],p)*1.5);const result={days:list.reduce((n,p)=>n+suggestedParkNights(p,basics),0)+legs.reduce((sum,d)=>sum+Math.max(0,Math.ceil(d/budget)-1),0)+1,miles:legs.reduce((n,d)=>n+d,0)};if(estimateCache.size<50000)estimateCache.set(key,result);return result;}
 const unique=list=>[...new Map(list.map(p=>[p.id||p.name,p])).values()];
 const covered=list=>pool.filter(g=>list.some(p=>parkInState(p,g.region))).length;
 const histogram=list=>[1,2,3,4,5,6].map(t=>list.filter(p=>parkPriority(p)===t).length);
 const cmp=(a,b)=>{const x=histogram(a),y=histogram(b);const coverage=covered(b)-covered(a);if(coverage)return coverage;if(x[0]!==y[0])return y[0]-x[0];for(let i=1;i<x.length;i++)if(x[i]!==y[i])return y[i]-x[i];const ar=[...a].sort(compareParkPriority),br=[...b].sort(compareParkPriority);for(let i=0;i<Math.min(ar.length,br.length);i++){const d=compareParkPriority(ar[i],br[i]);if(d)return d;}return estimate(a).miles-estimate(b).miles;};
 const mandatory=unique(explicit);if(estimate(mandatory).days>basics.days)return {chosen:[],notices:['Selected priority destinations require about '+estimate(mandatory).days+' days, including travel. Increase duration or choose fewer priority destinations.'],infeasible:true};
 const seeds=[mandatory];
 // Evaluate high-priority anchors across the entire requested geography before optimizing local distances.
 for(const p of [...all].sort(compareParkPriority).filter(p=>parkPriority(p)<=3).slice(0,48)){const list=unique([...explicit,p]);if(estimate(list).days<=basics.days)seeds.push(list);}
 let beam=seeds.sort(cmp).slice(0,32),best=beam[0]||[];
 for(let depth=0;depth<limit;depth++){
  const next=[];
  for(const list of beam){
   if(list.length>=limit)continue;
   const e=estimate(list);
   const candidates=all.filter(p=>!list.some(q=>sameRequiredPark(p,q))).map(p=>({p,trial:[...list,p]})).filter(x=>estimate(x.trial).days<=basics.days);
   candidates.sort((a,b)=>Number(covered(b.trial)>covered(list))-Number(covered(a.trial)>covered(list))||compareParkPriority(a.p,b.p)||(estimate(a.trial).miles-e.miles)-(estimate(b.trial).miles-e.miles));
   for(const x of candidates.slice(0,12))next.push(x.trial);
  }
  if(!next.length)break;
  const distinct=new Map(next.map(list=>[list.map(p=>String(p.id||p.name)).sort().join('|'),list]));
  beam=[...distinct.values()].sort(cmp).slice(0,32);if(cmp(beam[0],best)<0)best=beam[0];
 }
 for(const g of pool)if(!best.some(p=>parkInState(p,g.region)))notices.push('No estimated route meeting the current limits covers '+g.region.name+'. Review destination priorities or driving limits.');
 const omitted=all.filter(p=>parkPriority(p)<=2&&!best.some(q=>sameRequiredPark(p,q))).sort(compareParkPriority);
 if(omitted.length)notices.push('High-priority alternatives not selected by the estimated route: '+omitted.slice(0,8).map(p=>p.name).join(', ')+'.');
 return {chosen:ordered(best),notices};
}

function estimatedActivityMinutes(a){
 const known=visitMinutes(a);if(known)return known;
 if(a.designation==='national_park'||a.designation==='national_park_canada')return 240;
 if(a.designation==='state_park')return 180;
 if(/\b(trail|hike|hiking|scenic drive)\b/i.test(a.name||''))return 150;
 if(/\b(museum|cave|beach|wildlife)\b/i.test(a.name||''))return 120;
 return 60;
}
const activityRoadCache=new Map();
async function activityRoadDistance(origin,entries){
 if(!origin||!entries.length)return;
 const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
 if(!valid(origin)){for(const e of entries)e.cell.textContent='Unavailable';return;}
 const pending=[];
 for(const e of entries){
  if(e.a.latitude==null||e.a.longitude==null){e.cell.textContent='Unavailable';continue;}
  const dest=C.point(e.a);if(!valid(dest)){e.cell.textContent='Unavailable';continue;}
  const key=[...origin,...dest].join(',');
  if(activityRoadCache.has(key)){e.cell.textContent=activityRoadCache.get(key);continue;}
  pending.push({...e,dest,key});e.cell.textContent='Loading…';
 }
 for(let i=0;i<pending.length;i+=30){
  const batch=pending.slice(i,i+30),points=[origin,...batch.map(e=>e.dest)];
  try{
   const data=await json('https://routing.openstreetmap.de/routed-car/table/v1/driving/'+points.map(p=>p[1]+','+p[0]).join(';')+'?sources=0&annotations=distance');
   batch.forEach((e,j)=>{const meters=data.distances?.[0]?.[j+1],label=Number.isFinite(meters)&&meters>=0?(meters/1609.344).toFixed(1)+' mi':'Unavailable';if(label!=='Unavailable')activityRoadCache.set(e.key,label);e.cell.textContent=label;});
  }catch{batch.forEach(e=>{e.cell.textContent='Unavailable';});}
 }
}
function recommendedStay(s,pace='Balanced'){
 if(s.attractionOnly||s.kind==='attraction')return 0;
 if(s.transit||!s.activities?.length)return 1;
 return dailyActivityRows({...s,nights:120},pace).reduce((n,r)=>Math.max(n,r.day+1),1);
}
function dailyActivityRows(stop,pace='Balanced'){
 if(stop.ferryPark)return (stop.activities||[]).map(a=>({a,day:1,mins:estimatedActivityMinutes(a),estimated:true,overload:false}));
 const capacity=pace==='Relaxed'?240:pace==='Active'?420:330,days=Math.max(1,stop.nights),rows=[];let day=0,used=0;
 for(const a of stop.activities||[]){
  const mins=estimatedActivityMinutes(a),local=a.latitude!=null&&a.longitude!=null?C.miles(stopPoint(stop),C.point(a)):0,load=mins+Math.min(120,Math.round(local*3));
  if(used&&used+load>capacity&&day<days-1){day++;used=0;}
  rows.push({a,day,mins,estimated:visitMinutes(a)==null||a.metadata?.duration_estimated===true,overload:used+load>capacity});used+=load;
 }
 return rows;
}
function activitySchedule(stop,limit=Infinity,pace='Balanced'){
 if(stop.ferryPark)return {nights:2,days:[[],(stop.activities||[]).map(a=>a.name)],activities:stop.activities||[]};
 const capacity=pace==='Relaxed'?240:pace==='Active'?420:330;
 const unique=[];for(const a of [...(stop.options||[]),...(stop.activities||[])])if(!unique.some(b=>a.name.toLowerCase()===b.name.toLowerCase()))unique.push(a);
 const selected=unique.filter(a=>sightPriority(a)<=3||a.designation||stop.activities?.some(b=>b.name===a.name)).sort((a,b)=>sightPriority(a)-sightPriority(b));
 const days=[],activities=[];let used=0;
 for(const a of selected){
  const local=a.latitude!=null&&a.longitude!=null?C.miles(stopPoint(stop),C.point(a)):0;
  const minutes=estimatedActivityMinutes(a)+Math.min(120,Math.round(local*3));
  const blocks=Math.max(1,Math.ceil(minutes/capacity)),next=days.length===0||used+minutes>capacity;
  if((next?days.length+blocks:days.length)>limit)continue;
  if(next){days.push([]);used=0;}
  days.at(-1).push(a.name);activities.push(a);used+=minutes;
  for(let i=1;i<blocks;i++)days.push([]);
  if(blocks>1)used=minutes%capacity||capacity;
 }
 return {nights:Math.max(1,days.length),days:days.length?days:[[]],activities};
}
function importantSight(a){
 if(!a||a.attraction_type==='park_visit'||a.designation)return false;
 if(/\b(visitor cent(?:er|re)|parking|shuttle|picnic area|permit|campground)\b/i.test(a.name||''))return false;
 return sightPriority(a)<=2||/\bP[12]\b/i.test(a.metadata?.priority_tier||'')||(/^(hike|trail|beach)$/i.test(a.attraction_type||'')||/\b(trails?|beach|birding|paddling|swimming)\b/i.test(a.name||''))&&roadTripPlace(a);
}
async function addParkAsBaseOrStop(park){
 const existing=model.stops.find(s=>[s.park,...(s.groupedParks||[])].some(p=>sameRequiredPark(p,park)));if(existing)return existing;
 if(roadInaccessiblePark(park)){(model.accommodationNotices??=[]).push(park.name+': not accessible by private road vehicle.');return null;}
 const center=C.point(park);
 const protectedPark=park.ferryPark||parkPriority(park)<=3||missingRegions(model.basics,model.stops).some(r=>parkInState(park,r))||requiredParks(model.basics).some(p=>sameRequiredPark(p,park))||(model.priorityAnchors||[]).some(p=>sameRequiredPark(p,park));
 const profile=model.basics.activityProfiles?.[park.id||park.name];let sights=park.ferryPark?[]:profile?.known?profile.sights:await parkSights(park,center).catch(()=>[]);if(!sights.length&&protectedPark&&!park.ferryPark){sights=[{...park,name:'Explore '+park.name+' (activities to confirm)',attraction_type:'park_visit',duration_minutes:180,must_see:true,metadata:{...park.metadata,duration_estimated:true}}];}
 if(!protectedPark&&!sights.some(importantSight)){(model.accommodationNotices??=[]).push(park.name+': optional sightseeing stop not added; no documented important activity.');return null;}
 const nearby=model.stops.filter(s=>!park.ferryPark&&!s.ferryPark&&s.campground&&!s.transit&&!s.attractionOnly&&!s.selectedCamp&&C.miles(stopPoint(s),center)<=30);
 if(nearby.length){
  const roads=await mappedRoadDistances(nearby.map(s=>({...s.campground,_base:s})),center,30);
  roads.sort((a,b)=>a.road_miles-b.road_miles);
  if(roads.length){
   const base=roads[0]._base;
   const visit={...park,must_see:true,attraction_type:'park_visit',duration_minutes:park.designation==='state_park'?180:240};
   (base.groupedParks??=[]).push(park);
   for(const a of (sights.length?sights.slice(0,5):[visit]))if(!base.options.some(b=>b.name.toLowerCase()===a.name.toLowerCase()))base.options.push(a);
   base.recommendedNights=Math.max(base.recommendedNights||1,activitySchedule(base,Infinity,model.basics.pace).nights);base.notes=[base.notes,'Also explore '+park.name+' from this base ('+Math.round(roads[0].road_miles)+' road miles).'].filter(Boolean).join(' ');
   return base;
  }
 }
 const s=await createStop(park,sights);s.recommendedNights=Math.max(suggestedParkNights(park,model.basics),activitySchedule(s,Infinity,model.basics.pace).nights);const issue=accommodationIssue(s,model.basics.vehicle);if(issue){(model.accommodationNotices??=[]).push(park.name+': '+issue);if(!s.campground&&(parkPriority(park)<=2||requiredParks(model.basics).some(p=>sameRequiredPark(p,park)))){s.notes=[s.notes,'Unresolved overnight accommodation — find a suitable campground before booking.'].filter(Boolean).join(' ');model.stops.push(s);return s;}return null;}model.stops.push(s);return s;
}
async function fillRemainingDays(candidates){
 const {basics,stops}=model;let spare=allocateActivityStays(stops,basics);
 const attempted=new Set(stops.flatMap(s=>[s.park,...(s.groupedParks||[])].filter(Boolean).map(p=>p.id||p.name)));
 // Use real remaining nights, after road breaks and activity stays, rather than the rough pre-route estimate.
 for(let pass=0;spare>0&&pass<Math.min(24,basics.days);pass++){
  const pts=[basics.start.point,...stops.map(stopPoint),basics.end.point];
  const ranked=candidates.filter(p=>!attempted.has(p.id||p.name)&&!roadInaccessiblePark(p)&&(!p.metadata?.coverage_status||p.metadata.coverage_status!=='inventory_record_needs_agency_validation'||/\bstate park\b/i.test(p.name)&&!/(addition|\binn\b|\btrail\b)/i.test(p.name))&&(basics.tripType!=='state'||p.designation==='state_park')&&p.latitude!=null&&p.longitude!=null&&(parkPriority(p)<=3||basics.activityProfiles?.[p.id]?.known)).map(p=>{let best={extra:Infinity,index:0};for(let i=0;i<pts.length-1;i++){const extra=C.miles(pts[i],C.point(p))+C.miles(C.point(p),pts[i+1])-C.miles(pts[i],pts[i+1]);if(extra<best.extra)best={extra,index:i};}return {p,...best};}).filter(x=>x.extra<=Math.min(100,(basics.hours?basics.hours*45:basics.distance||250)/2)).sort((a,b)=>Number(missingRegions(basics,stops).some(r=>parkInState(b.p,r)))-Number(missingRegions(basics,stops).some(r=>parkInState(a.p,r)))||compareParkPriority(a.p,b.p)||a.extra-b.extra);
  if(!ranked.length)break;const {p,index}=ranked[0];attempted.add(p.id||p.name);
  const before=stops.slice();let added;try{added=await createStop(p,basics.activityProfiles?.[p.id]?.known?basics.activityProfiles[p.id].sights:null);if(!added.campground||accommodationIssue(added,basics.vehicle))continue;if(!added.options.length){added.options=[{...p,name:'Explore '+p.name+' (activities to confirm)',attraction_type:'park_visit',must_see:true,duration_minutes:180,metadata:{...p.metadata,duration_estimated:true}}];}added.recommendedNights=suggestedParkNights(p,basics);const trial=before.slice();trial.splice(index,0,added);const route=await calculateRoute(basics,trial);if(route.legs.slice(index,index+2).some(l=>exceedsDriveLimits(l.distance,l.duration,basics)))continue;stops.splice(0,stops.length,...trial);model.route=route;geometry=route.geometry;spare=allocateActivityStays(stops,basics);}catch(e){(model.accommodationNotices??=[]).push(p.name+': additional stop could not be verified.');}
 }
 return spare;
}
function allocateActivityStays(stops,basics){
 const overnight=stops.filter(s=>!s.attractionOnly),dest=overnight.filter(s=>!s.transit).sort((a,b)=>compareParkPriority(a.park,b.park));
 overnight.forEach(s=>{s.nights=s.ferryPark?2:1;});
 let spare=Math.max(0,basics.days-1-overnight.reduce((n,s)=>n+s.nights,0));
 for(const s of dest){
  if(s.ferryPark)continue;
  const schedule=activitySchedule(s,1+spare,basics.pace);
  s.nights=Math.min(1+spare,Math.max(schedule.nights,s.recommendedNights||1));s.activities=schedule.activities;s.activityDays=schedule.days;spare-=s.nights-1;
 }
 return spare;
}
function showForm(){
 body.replaceChildren();const form=el('form',null,{class:'np-form'}),name=input('text',''),days=input('number','',{min:2,max:120,step:1,required:''}),date=input('date',''),start=locationField('Starting point'),end=locationField('Ending point'),same=input('checkbox');same.checked=true;end.box.hidden=true;
 const tripType=select([['national','National park adventure'],['state','State park adventure'],['region','Explore a state or region'],['custom','Custom road trip'],['inspire','Inspire me']],'national');
 const vehicle=select([['car','Car / SUV – tent camping'],['motorhome','Motorhome / camper van'],['trailer','Fifth wheel / travel trailer']],'car'),length=input('number','',{min:1,max:100,step:.1}),lenField=field('RV / trailer length (feet)',length);lenField.hidden=true;vehicle.onchange=()=>{lenField.hidden=vehicle.value==='car';length.required=vehicle.value!=='car';};
 const distance=input('number',250,{min:25,max:600,step:1}),hours=input('number',4,{min:1,max:12,step:.5}),parkType=select([['national','National parks first'],['both','National and state parks']],'national');
 const sameLabel=el('label',null,{class:'np-check'});sameLabel.append(same,' Return to my starting point');same.onchange=()=>end.box.hidden=same.checked;
 const selected=[],states=[],searchBox=el('div'),kind=select([['national','National parks'],['statepark','State parks'],['state','States'],['campground','Campgrounds'],['attraction','Attractions']],'national'),term=input('search','',{placeholder:'Type a name…',autocomplete:'off'}),results=el('div',null,{class:'np-location-results','aria-live':'polite'}),picked=el('div');let token=0,timer;
 const stateNames='AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming'.split('|').map(x=>{const [code,name]=x.split(':');return {code,name};});
 function refresh(){picked.replaceChildren(el('h4','Selected destinations ('+(selected.length+states.length)+')'));for(const [arr,item,label] of [...states.map(x=>[states,x,x.name]),...selected.map(x=>[selected,x,x.place.name])]){const row=el('div',null,{class:'np-selected-row'});row.append(el('span',label),btn('Remove',()=>{arr.splice(arr.indexOf(item),1);refresh();}));picked.append(row);}}
 function add(place,k){if(k==='state'){if(!states.some(x=>x.code===place.code))states.push(place);}else if(!selected.some(x=>x.kind===k&&x.place.id===place.id))selected.push({kind:k,place});term.value='';token++;results.replaceChildren();refresh();term.focus();}
 function suggest(){clearTimeout(timer);const t=++token,q=term.value.trim(),k=kind.value;results.replaceChildren();if(q.length<2)return;timer=setTimeout(async()=>{try{let rows;if(k==='state')rows=stateNames.filter(x=>x.name.toLowerCase().includes(q.toLowerCase())||x.code.toLowerCase()===q.toLowerCase());else{let req=db().from(k==='campground'?'npt_campgrounds':k==='attraction'?'npt_attractions':'npt_parks').select('*').ilike('name','%'+q.replace(/[%_]/g,'')+'%').not('latitude','is',null).not('longitude','is',null);if(k==='national')req=req.in('designation',['national_park','national_park_canada']);if(k==='statepark')req=req.eq('designation','state_park');rows=await query(req.order('name').limit(25));}if(t!==token||!form.isConnected)return;for(const p of rows)results.append(btn([p.name,p.region].filter(Boolean).join(' · '),()=>add(p,k==='national'||k==='statepark'?'park':k)));if(!rows.length)results.textContent='No mapped matches.';}catch{if(t===token)results.textContent='Search unavailable. Try again.';}},250);}
 term.oninput=suggest;kind.onchange=()=>{term.value='';suggest();term.focus();};searchBox.append(field('Search category',kind),field('Where would you like to visit?',term),results,picked);refresh();
 const destination={get:()=>states[0]||null,hasText:()=>false},discovery={selected};
 const pages=Array.from({length:6},()=>el('section')),titles=['What kind of trip are you planning?','Where would you like to go?','How are you traveling?','How far do you like to drive?','What do you enjoy doing?','Review your trip'];
 const intro=el('p','Choose one or more destinations, or leave them empty for suggestions.',{class:'np-muted'});
 pages[0].append(field('Trip type',tripType));pages[1].append(start.box,sameLabel,end.box,field('Number of days',days),intro,searchBox);
 pages[2].append(field('Vehicle / camping type',vehicle),lenField);
 pages[3].append(field('Maximum driving hours per day',hours),el('p','Driving hours take priority. You can refine mileage in Trip parameters.',{class:'np-muted'}));
 const interestPatterns={Hiking:'trail|hik', 'Scenic drives':'scenic|drive|road|overlook', Wildlife:'wildlife|animal|bird', Photography:'viewpoint|overlook|sunset|sunrise', 'History & culture':'historic|museum|monument|culture', 'Water activities':'lake|river|waterfall|kayak|boat', Cycling:'bike|cycl'};const interestInputs=Object.entries(interestPatterns).map(([label,pattern])=>{const check=input('checkbox');const row=el('label',null,{class:'np-check'});row.append(check,' '+label);pages[4].append(row);return {label,pattern,check};});pages[4].prepend(el('p','Must-see attractions are always prioritized. Select additional interests (optional).',{class:'np-muted'}));
 const review=el('div');pages[5].append(review,el('p','Add a departure date later in Trip parameters to turn day numbers into calendar dates.',{class:'np-muted'}));
 const progress=el('p','',{class:'np-muted','aria-live':'polite'}),heading=el('h3'),nav=el('div',null,{class:'np-actions'}),back=btn('Back',()=>go(step-1)),next=btn('Continue',()=>{try{validate(step);go(step+1);}catch(e){say(e.message);}},true),submit=el('button','Build my trip',{type:'submit',class:'btn primary'});let step=0;
 function validate(i){if(i===1){if(!start.get()||!same.checked&&!end.get())throw Error('Find and select your starting and ending locations.');if(!days.checkValidity())throw Error('Enter a trip duration from 2 to 120 days.');}if(i===2&&vehicle.value!=='car'&&!length.checkValidity())throw Error('Enter your RV or trailer length.');if(i===3&&!hours.checkValidity())throw Error('Enter valid driving hours.');}
 function go(i){step=Math.max(0,Math.min(5,i));say('');progress.textContent='Step '+(step+1)+' of 6';heading.textContent=titles[step];pages.forEach((p,j)=>p.hidden=j!==step);back.hidden=step===0;next.hidden=step===5;submit.hidden=step!==5;if(step===5)review.replaceChildren(el('p',tripType.options[tripType.selectedIndex].text),el('p',start.get().name+' → '+(same.checked?start.get().name:end.get().name)),el('p',days.value+' days · '+vehicle.options[vehicle.selectedIndex].text+' · '+(hours.value||'Flexible')+' driving hours'),el('p',[...states.map(x=>x.name),...selected.map(x=>x.place.name)].join(', ')||'Recommend destinations'));heading.scrollIntoView({block:'nearest'});}
 tripType.onchange=()=>{parkType.value=tripType.value==='national'?'national':'both';kind.value=tripType.value==='state'?'statepark':tripType.value==='region'?'state':'national';kind.onchange();};
 nav.append(back,next,submit);form.append(progress,heading,...pages,status,nav);body.append(form);form.addEventListener('keydown',e=>{if(e.key==='Enter'&&step!==5&&e.target.tagName==='INPUT')e.preventDefault();});go(0);
 form.noValidate=true;form.onsubmit=e=>{e.preventDefault();if(step!==5)return;const invalid=[...form.querySelectorAll('input,select')].find(x=>!x.validity.valid);if(invalid){say((invalid.closest('label')?.querySelector('span')?.textContent||'Field')+': '+invalid.validationMessage);invalid.scrollIntoView({block:'center'});invalid.focus();return;}run(async()=>{if(!start.get()||!same.checked&&!end.get())throw Error('Find and select your starting and ending locations.');if(distance.value===''&&!hours.value)throw Error('Enter a preferred distance or a maximum driving-hours limit.');if(destination.hasText()&&!destination.get())throw Error('Select a destination suggestion, or clear the field for an automatic route.');say('Finding parks and nearby campgrounds…');const basics={name:'',days:Number(days.value),date:date.value,start:start.get(),end:same.checked?start.get():end.get(),hours:hours.value?Number(hours.value):null,destination:destination.get(),requiredRegions:states.map(s=>({...s})),requiredParks:selected.filter(x=>x.kind==='park').map(x=>({...x.place})),distance:distance.value===''?null:Number(distance.value),vehicle:{type:vehicle.value,rvLength:vehicle.value==='car'?null:Number(length.value)},parkType:parkType.value,tripType:tripType.value,interests:interestInputs.filter(x=>x.check.checked).map(x=>({label:x.label,pattern:x.pattern}))};
 const buildInitial=async(decisions=null)=>{say('Checking park priorities and catalog data…');let parks=await query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url,metadata').in('designation',['national_park','national_park_canada']).not('latitude','is',null));
 // State parks near the start provide options for shorter trips and explicit state-park preferences.
 const planningDistance=basics.hours!=null?basics.hours*45:basics.distance;const [lat,lon]=basics.destination?.point||basics.start.point,span=Math.min(12,planningDistance/50);
 const state=await query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url,metadata').eq('designation','state_park').gte('latitude',lat-span).lte('latitude',lat+span).gte('longitude',lon-span*1.6).lte('longitude',lon+span*1.6).limit(500));
 const pick=p=>C.chooseParks(p,basics.start.point,basics.end.point,basics.days,basics.hours,planningDistance);
 let chosen=pick(tripType.value==='state'?state:basics.parkType==='both'?[...parks,...state]:parks);if(!chosen.length)chosen=pick(state);chosen=chosen.filter(p=>!roadInaccessiblePark(p));
 const notices=[];let regionCandidates=[],priorityAnchors=[];
 if(states.length){
  const groups=await Promise.all(states.map(async region=>({region,parks:await parksInState(region,parks,true)})));
  regionCandidates=groups.flatMap(g=>g.parks).filter(p=>p.latitude!=null&&p.longitude!=null&&!/isle royale|dry tortugas|channel islands|mackinac (island|state park)/i.test(p.name)&&(!p.metadata?.coverage_status||p.metadata.coverage_status!=='inventory_record_needs_agency_validation'||/\bstate park\b/i.test(p.name)&&!/(addition|\binn\b|\btrail\b)/i.test(p.name))).filter(p=>tripType.value!=='state'||p.designation==='state_park');
  await loadActivityProfiles(groups.flatMap(g=>g.parks).concat(basics.requiredParks),basics);
  const anchors=statePriorityAnchors(groups,basics.requiredParks),estimate=estimateAnchorDays(basics,anchors,planningDistance);
  if(!decisions&&(estimate===null||estimate>basics.days)){
   const panel=priorityDecisionPanel(anchors,basics,async decisions=>{await buildInitial(decisions);},()=>{panel.remove();form.hidden=false;});form.hidden=true;body.append(panel);panel.scrollIntoView({block:'start'});return;
  }
  const skip=(decisions||[]).filter(x=>x.choice==='skip').map(x=>x.p),prefer=decisions?decisions.filter(x=>x.choice==='prefer').map(x=>x.p):anchors;
  const filtered=groups.map(g=>({...g,parks:g.parks.filter(p=>!skip.some(q=>sameRequiredPark(p,q))||basics.requiredParks.some(q=>sameRequiredPark(p,q)))}));
  regionCandidates=regionCandidates.filter(p=>!skip.some(q=>sameRequiredPark(p,q)));
  const priorityParks=await Promise.all([...new Map([...basics.requiredParks,...prefer].filter(p=>!roadInaccessiblePark(p)||/isle royale/i.test(p.name)).map(p=>[p.id||p.name,p])).values()].map(ferryAnchor));
  priorityAnchors=priorityParks;const plan=planRegions(filtered,basics,planningDistance,tripType.value,priorityParks);
  if(plan.infeasible){if(!decisions)throw Error(plan.notices[0]);throw Error(plan.notices[0]+' Return to the priority selection and uncheck a destination.');}chosen=plan.chosen;notices.push(...plan.notices);
 }else if(selected.length)chosen=selected.filter(x=>x.kind==='park').map(x=>x.place);
 if(!chosen.length&&!selected.length)throw Error('No catalog route fits those driving preferences. Increase the distance or choose a closer ending point.');
 const anchorParkId=null;model={version:1,basics,stops:[],route:null,priorityAnchors};for(const p of chosen){say('Finding stays and attractions near '+p.name+'…');await addParkAsBaseOrStop(p);}
 for(const park of selected.filter(x=>x.kind==='park').map(x=>x.place)){if(model.stops.some(s=>s.park?.id===park.id||s.groupedParks?.some(p=>p.id===park.id)))continue;await addParkAsBaseOrStop(park);}for(const camp of selected.filter(x=>x.kind==='campground').map(x=>x.place)){const nearby=model.stops.map(s=>({s,d:C.miles(C.point(s.park),C.point(camp))})).filter(x=>!x.s.selectedCamp).sort((a,b)=>a.d-b.d);if(nearby[0]&&nearby[0].d<=15){nearby[0].s.campground=camp;nearby[0].s.selectedCamp=true;}else model.stops.push({park:{id:null,name:camp.name,region:camp.region,latitude:camp.latitude,longitude:camp.longitude},nights:1,campground:camp,activities:[],options:[],notes:'Selected before building the itinerary.'});}
 for(const address of selected.filter(x=>x.kind==='address').map(x=>x.place)){model.stops.push({park:{id:null,name:address.name,region:address.region,latitude:address.latitude,longitude:address.longitude},nights:1,kind:'address',addressOnly:true,campground:null,activities:[],options:[],notes:'Address stop selected before building the itinerary.'});}
 for(const attraction of selected.filter(x=>x.kind==='attraction').map(x=>x.place)){const exists=model.stops.some(s=>s.park?.name?.toLowerCase()===attraction.name.toLowerCase()||s.activities?.some(a=>a.name?.toLowerCase()===attraction.name.toLowerCase()));if(exists)continue;model.stops.push({park:{id:null,name:attraction.name,region:attraction.region,latitude:attraction.latitude,longitude:attraction.longitude,official_url:attraction.official_url},nights:0,campground:null,activities:[attraction],options:[attraction],attractionOnly:true,notes:'Must-stop attraction selected before building the itinerary.'});}
 if(!model.stops.length)throw Error('No road-accessible destination with a suitable campground was found. Try other destinations; campground data may be incomplete.');
 if(model.stops.filter(s=>!s.attractionOnly).length>basics.days-1)throw Error('There are more overnight stops than available nights. Increase the trip length or remove a selected campground.');
 model.stops=sequenceStops(model.stops,basics.start.point,basics.end.point,anchorParkId);
 // Recover missing required states before allocating optional destinations.
 for(const region of missingRegions(basics,model.stops)){
  const ranked=regionCandidates.filter(p=>parkInState(p,region)&&!roadInaccessiblePark(p)&&!model.stops.some(s=>[s.park,...(s.groupedParks||[])].some(q=>sameRequiredPark(p,q)))).sort((a,b)=>(Number(b.designation==='national_park')-Number(a.designation==='national_park'))||compareParkPriority(a,b)||C.miles(basics.start.point,C.point(a))-C.miles(basics.start.point,C.point(b)));
  for(const p of ranked.slice(0,8)){if(!missingRegions(basics,model.stops).some(x=>x.code===region.code)||model.stops.length>=basics.days-1)break;await addParkAsBaseOrStop(p);}
 }
 model.stops=sequenceStops(model.stops,basics.start.point,basics.end.point);
 const attempted=new Set(model.stops.flatMap(s=>[s.park?.id,...(s.groupedParks||[]).map(p=>p.id)]));
 for(let pass=0;pass<Math.min(12,basics.days);pass++){
  const demand=model.stops.filter(s=>!s.attractionOnly).reduce((n,s)=>n+Math.max(s.recommendedNights||1,activitySchedule(s,Infinity,basics.pace).nights),0);
  const pts=[basics.start.point,...model.stops.map(stopPoint),basics.end.point];
  const transit=pts.slice(1).reduce((n,p,i)=>n+Math.max(0,Math.ceil(C.miles(pts[i],p)*1.5/planningDistance)-1),0);
  if(demand+transit>=basics.days-1||model.stops.length>=Math.min(30,basics.days-1))break;
  const score=p=>Math.min(...pts.map(q=>C.miles(q,C.point(p))))-parkPriorityBonus(p);
  const next=regionCandidates.filter(p=>!attempted.has(p.id)&&(parkPriority(p)<=3||!basics.activityProfiles||basics.activityProfiles[p.id]?.known)&&demand+transit+suggestedParkNights(p,basics)<=basics.days-1&&Math.min(...pts.map(q=>C.miles(q,C.point(p))))<=planningDistance).sort((a,b)=>compareParkPriority(a,b)||score(a)-score(b))[0];
  if(!next)break;attempted.add(next.id);
  say('Using remaining days to explore '+next.name+'…');await addParkAsBaseOrStop(next);
  model.stops=sequenceStops(model.stops,basics.start.point,basics.end.point);
 }
 say('Finding overnight breaks and must-see stops along your route…');
 let proposalNotice='';
 try{await completeInitialProposal();}catch(e){(model.accommodationNotices??=[]).push('Route completion: '+(e.message||'unavailable'));proposalNotice=[proposalNotice,'Some route suggestions could not be verified. Review highlighted driving legs or use Recalculate trip.'].filter(Boolean).join(' ');}
 const spare=await fillRemainingDays(regionCandidates);
 if(spare>0)proposalNotice=[proposalNotice,spare+' requested day(s) remain unallocated. Add more attractions or destinations, or extend a stay if desired.'].filter(Boolean).join(' ');
 dirty=true;await render();
 const gaps=missingDestinations(basics,model.stops),details=[...new Set([...notices,...(model.accommodationNotices||[])])];
 const actual=1+model.stops.reduce((n,s)=>n+s.nights,0);
 const pending=model.stops.filter(s=>s.roadDistancePending).length;
 const summary=[actual!==basics.days?'Incomplete proposal: '+actual+' of '+basics.days+' requested days.':'',gaps.length?'Missing required destinations: '+gaps.map(p=>p.name).join(', ')+'.':'',pending?pending+' campground distance(s) need verification.':''].filter(Boolean).join(' ');
 if(summary||proposalNotice)say([summary,proposalNotice].filter(Boolean).join(' '));
 if(details.length){const disclosure=el('details',null,{class:'np-review-category'});disclosure.append(el('summary','Planning details ('+details.length+')'));const list=el('ul');for(const note of details)list.append(el('li',note));disclosure.append(list);body.prepend(disclosure);}
 };await buildInitial();
 });};
}
function preTripSearch(start,destination,vehicle,length){
 const box=el('details',null,{class:'np-search np-pretrip-search'}),summary=el('summary','Find places before building the trip'),intro=el('p','Search parks and recorded attractions in your selected state or park, search for campgrounds, or enter a full street address to add a stop such as a friend’s home.',{class:'np-muted'}),kind=select([['place','Parks & attractions'],['campground','Campsites'],['address','Direct address']],'place'),term=input('search','',{placeholder:'Search by name','aria-label':'Search places by name'}),radius=select([['15','Within 15 miles'],['30','Within 30 miles'],['50','Within 50 miles'],['100','Within 100 miles'],['500','Whole state']],'30'),full=input('checkbox'),fit=input('checkbox'),results=el('div',null,{class:'np-discovery-results'}),selectedBox=el('div',null,{class:'np-selected-places'}),address=locationField('Full street address'),addressPanel=el('div',null,{class:'np-address-search',hidden:''}),selected=[],msg=el('p','Search parks and attractions, or choose Campsites. Type at least 2 characters to see suggestions, or choose Direct address to add a stop.',{role:'status'});
 full.checked=false;fit.checked=false;radius.setAttribute('aria-label','Search radius');
 const controls=el('div',null,{class:'np-discovery-controls'}),termField=field('Search name',term),radiusField=field('Search radius',radius);controls.append(field('Search for',kind),termField,radiusField);addressPanel.append(address.box,btn('Add address to trip',()=>{const place=address.get();if(!place)throw Error('Find and select a full address first.');if(selected.some(x=>x.kind==='address'&&x.place.name===place.name))return;selected.push({kind:'address',place:{name:place.name,latitude:place.point[0],longitude:place.point[1],region:'Direct address'}});refreshSelected();say('Address added as a trip stop.');}));
 const filters=el('div',null,{class:'np-inline'}),fullLabel=el('label',null,{class:'np-check'}),fitLabel=el('label',null,{class:'np-check'});fullLabel.append(full,' Full hookups only');fitLabel.append(fit,' Only show campgrounds with confirmed fit for selected vehicle');filters.append(fullLabel,fitLabel);
 const refreshSelected=()=>{selectedBox.replaceChildren(el('h4','Selected places ('+selected.length+')'));if(!selected.length){selectedBox.append(el('p','Nothing selected yet.',{class:'np-muted'}));return;}for(const item of selected){const row=el('div',null,{class:'np-selected-row'});row.append(el('span',({park:'Park · ',campground:'Campsite · ',address:'Address · ',attraction:'Attraction · '}[item.kind]||'Place · ')+item.place.name),btn('Remove',()=>{selected.splice(selected.indexOf(item),1);refreshSelected();}));selectedBox.append(row);}};
 const radiusStateOption=[...radius.options].find(o=>o.value==='500');if(radiusStateOption)radiusStateOption.hidden=true;
 const help=el('small','State destinations search the selected state’s parks and their recorded attractions. Park destinations search that park and its recorded attractions; otherwise choose a search radius.',{class:'np-muted np-radius-help'});
 const discoverTarget=async()=>{const d=destination.get();let park=d?.park?.id?d.park:d?.place?.npt_parks?.id?d.place.npt_parks:null;const parkId=d?.place?.park_id;if(!park&&parkId){const parent=await query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url').eq('id',parkId).limit(1));park=parent[0]||null;}if(d?.point)return {center:d.point,label:d.name,state:false,park};if(d?.code){const parks=await parksInState(d);if(!parks.length)throw Error('No mapped parks were found for '+d.name+'. Search a specific park instead.');return {center:[parks.reduce((n,p)=>n+Number(p.latitude),0)/parks.length,parks.reduce((n,p)=>n+Number(p.longitude),0)/parks.length],label:d.name,state:true,stateInfo:d,parks,park:null};}const p=start.get()?.point;if(!p)throw Error('Select a starting point or destination before searching.');return {center:p,label:start.get().name,state:false,park:null};};
 const setRadiusMode=()=>{const isState=Boolean(destination.get()?.code);if(radiusStateOption)radiusStateOption.hidden=!isState;if(isState&&radius.value!=='500')radius.value='500';if(!isState&&radius.value==='500')radius.value='30';};
 let searchSequence=0,searchTimer;
 const paintRows=(rows,center,isCamp,range,needle,token)=>{if(token!==searchSequence)return;rows=rows.filter(c=>(!needle||[c.name,c.operator,c.metadata?.brand,c.region].filter(Boolean).join(' ').toLowerCase().includes(needle))&&(!isCamp||(!full.checked||c.electric_hookups===true&&c.water_hookups===true&&c.sewer_hookups===true)&&(!fit.checked||C.fit(c,{type:vehicle.value,rvLength:vehicle.value==='car'?null:Number(length.value)}).ok&&!C.fit(c,{type:vehicle.value,rvLength:vehicle.value==='car'?null:Number(length.value)}).unknown)));
 rows.sort((a,b)=>C.miles(center,C.point(a))-C.miles(center,C.point(b)));msg.textContent=rows.length?rows.length+' matches within '+(range===500?'the selected state':range+' miles')+'. '+(isCamp?'Campground prices and site-specific availability are not reliably published in the catalog.':'Results are scoped to the selected state or park when one is selected.'):(isCamp?'No matches. Try a wider radius or a more specific search term.':'No matching parks or attractions in this scope. Try another name or select a different state or park.');results.replaceChildren();
 for(const place of rows.slice(0,30)){const card=el('article',null,{class:'np-result'}),title=el('h4',place.name),detail=el('p',isCamp?[place.operator||place.region,C.hookups(place),C.fit(place,{type:vehicle.value,rvLength:vehicle.value==='car'?null:Number(length.value)}).label].filter(Boolean).join(' · '):[place.designation==='state_park'?'State park':place.designation==='national_park'?'National park':place.attraction_type||place.category||'Attraction',place.npt_parks?.name,place.region].filter(Boolean).join(' · ')||'Place');card.append(title,detail);if(isCamp){const price=place.nightly_price??place.price_from??place.min_price;card.append(el('p',price!=null?'Listed starting price: '+price:'Price: check the campground website for your dates and site type.'));if(place.metadata?.amenities?.length)card.append(el('p','Listed amenities: '+place.metadata.amenities.join(' · ')));if(place.phone)card.append(el('p','Phone: '+place.phone));}card.append(link(place.official_url?'Official website':'Map listing',placeDetailsUrl(place)));const selectedKind=isCamp?'campground':(['national_park','national_park_canada','state_park'].includes(place.designation)?'park':'attraction');const add=btn(selected.some(x=>x.kind===selectedKind&&x.place.name===place.name)?'Added':'Add to trip',()=>{if(selected.some(x=>x.kind===selectedKind&&x.place.name===place.name))return;selected.push({kind:selectedKind,place});refreshSelected();add.textContent='Added';add.disabled=true;});card.append(add);results.append(card);}};
 const loadResults=async()=>{if(kind.value==='address')return;const token=++searchSequence,target=await discoverTarget();setRadiusMode();const range=Number(radius.value),center=target.center,needle=term.value.trim().toLowerCase(),isCamp=kind.value==='campground';msg.textContent='Searching '+(target.state?'across ':'near ')+target.label+'…';results.replaceChildren();let rows=[];if(isCamp){const jobs=needle?[campsNear(center,range),searchMappedCampgrounds(term.value.trim(),center,range),query(db().from('npt_campgrounds').select('*').ilike('name','%'+term.value.trim().replace(/[%_]/g,'')+'%').limit(60)).then(a=>a.filter(c=>c.latitude!=null&&C.miles(center,C.point(c))<=range))]:[campsNear(center,range),mappedCampgrounds(center,range)];const settled=await Promise.allSettled(jobs);for(const r of settled)if(r.status==='fulfilled')for(const c of r.value)if(!rows.some(x=>x.name.toLowerCase()===c.name.toLowerCase()&&C.miles(C.point(x),C.point(c))<.5))rows.push(c);if(settled.every(r=>r.status==='rejected'))throw Error('Campground search services are unavailable. Try again shortly.');}else if(kind.value==='place'){let parks=target.state?target.parks:target.park?[target.park]:[];let attractions=[];if(target.state||target.park){const ids=parks.map(p=>p.id).filter(Boolean);if(ids.length){let q=parkAttractions().in('park_id',ids);if(needle)q=q.ilike('name','%'+term.value.trim().replace(/[%_]/g,'')+'%');attractions=await query(q.order('name').limit(500));}}else{const [nearby,matchingParks]=await Promise.all([attractionCandidates(center,range,term.value.trim()),needle?query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url,metadata').in('designation',parkDesignations).ilike('name','%'+term.value.trim().replace(/[%_]/g,'')+'%').not('latitude','is',null).not('longitude','is',null).order('name').limit(100)):Promise.resolve([])]);parks=matchingParks.filter(p=>C.miles(center,C.point(p))<=range);attractions=nearby;}rows=rankAttractions([...parks,...attractions],term.value.trim(),center);}else rows=await attractionCandidates(center,range,term.value.trim());paintRows(isCamp?rows:rows.filter(roadTripPlace),center,isCamp,range,needle,token);};
 const search=btn('Search nearby',()=>run(loadResults));
 const suggest=()=>{clearTimeout(searchTimer);const needle=term.value.trim();if(needle.length<2){searchSequence++;results.replaceChildren();msg.textContent='Type at least 2 characters to see suggestions, or choose Search to browse nearby.';return;}searchTimer=setTimeout(()=>{loadResults().catch(e=>{msg.textContent=e.message||'Place suggestions are unavailable.';});},300);};
 term.addEventListener('input',suggest);kind.onchange=()=>{term.value='';searchSequence++;results.replaceChildren();const addressMode=kind.value==='address';termField.hidden=addressMode;radiusField.hidden=addressMode;addressPanel.hidden=!addressMode;search.hidden=addressMode;help.hidden=addressMode;filters.hidden=addressMode||kind.value!=='campground';msg.textContent=addressMode?'Enter the full street address, then choose Find location and select the matching result.':'Type at least 2 characters to see suggestions, or choose Search nearby to browse.';};
 destination.box.addEventListener('click',setRadiusMode);destination.box.addEventListener('input',setRadiusMode);radius.addEventListener('change',()=>{if(term.value.trim().length>=2)suggest();});
 box.append(summary,intro,controls,addressPanel,help,filters,search,msg,results,selectedBox);kind.addEventListener('change',()=>{const isCamp=kind.value==='campground';filters.hidden=!isCamp;fullLabel.hidden=!isCamp;fitLabel.hidden=!isCamp;});refreshSelected();return {box,selected};
}
async function campsNear(point,radius=30){const rows=await query(db().rpc('npt_nearby_campgrounds',{center_lat:point[0],center_lon:point[1],radius_miles:radius,required_rv_length_ft:null,require_full_hookups:false,include_unknown_fit:true,result_limit:100}).abortSignal(AbortSignal.timeout(15000)));if(!rows.length)return [];const details=await query(db().from('npt_campgrounds').select('*').in('id',rows.map(x=>x.id)).abortSignal(AbortSignal.timeout(15000)));const dist=new Map(rows.map(x=>[x.id,x.distance_miles]));return details.map(c=>({...c,distance_miles:dist.get(c.id)})).sort((a,b)=>a.distance_miles-b.distance_miles);}
async function mappedRoadDistances(camps,point,maxMiles=30){
 for(let offset=0;offset<camps.length;offset+=40){
  const batch=camps.slice(offset,offset+40),pts=[point,...batch.map(C.point)];
  try{
   const coords=pts.map(p=>p[1]+','+p[0]).join(';'),suffix='/table/v1/driving/'+coords+'?sources=0&annotations=distance';
   let data;try{data=await json('https://routing.openstreetmap.de/routed-car'+suffix);if(data.code!=='Ok'||!data.distances?.[0])throw Error('No distance matrix');}catch{data=await json('https://router.project-osrm.org'+suffix);}
   if(data.code!=='Ok'||!data.distances?.[0])throw Error('No distance matrix');
   batch.forEach((c,i)=>{const meters=data.distances?.[0]?.[i+1];c.road_miles=meters==null?null:meters/1609.344;});
  }catch{batch.forEach(c=>c.road_miles=null);}
 }
 return camps.filter(c=>c.road_miles!=null&&c.road_miles<=maxMiles);
}
async function createStop(park,knownSights=null){
 if(roadInaccessiblePark(park))return {park,nights:1,campground:null,activities:[],options:[],notes:'Road-inaccessible destination; choose an alternative.'};
 const center=C.point(park),used=model.stops.map(s=>s.campground).filter(Boolean),unused=c=>!used.some(x=>(x.id&&c.id&&x.id===c.id)||(x.name.toLowerCase()===c.name.toLowerCase()&&C.miles(C.point(x),C.point(c))<.5));
 const campResults=await Promise.allSettled([campsNear(center,30),park.id&&!park.ferryPark?query(db().from('npt_campgrounds').select('*').eq('park_id',park.id).not('latitude','is',null).not('longitude','is',null).limit(200)):Promise.resolve([])]);const camps=[...new Map(campResults.flatMap(r=>r.status==='fulfilled'?r.value:[]).filter(c=>C.miles(center,C.point(c))<=30).map(c=>[c.id||c.name,{...c,distance_miles:c.distance_miles??C.miles(center,C.point(c))}])).values()];
 const valid=c=>validOvernightBreak(c,model.basics.vehicle)&&unused(c)&&!/\b(cabins? only|inn cabins|group camp only)\b/i.test(c.name||'');
 const inside=camps.filter(c=>park.id&&c.park_id===park.id&&valid(c)&&c.metadata?.park_relationship!=='outside');
 const outside=camps.filter(c=>valid(c)&&!inside.includes(c));
 let fits=inside.length?[...inside]:await mappedRoadDistances(outside,center,30);let discovered=[];
 if(!fits.length){
  try{
   let mapped=await mappedCampgrounds(C.point(park),40);if(!mapped.length){const terms=[park.name+' campground','RV park'];const found=await Promise.allSettled(terms.map(term=>searchMappedCampgrounds(term,center,30)));mapped.push(...found.flatMap(x=>x.status==='fulfilled'?x.value:[]));}
   discovered=mapped.filter(valid).map(c=>({...c,distance_miles:C.miles(center,C.point(c))}));
   const roadNearby=await mappedRoadDistances(discovered,C.point(park),30);
   fits=roadNearby.filter(valid);
  }catch{}
 }
 let provisionalCamp=false;
 if(!fits.length){fits=[...outside,...discovered].filter(c=>c.road_miles==null&&Number.isFinite(c.distance_miles)&&c.distance_miles<=20);provisionalCamp=!!fits.length;}
 fits.sort((a,b)=>Number(!inside.includes(a))-Number(!inside.includes(b))||Number(C.fit(a,model.basics.vehicle).unknown)-Number(C.fit(b,model.basics.vehicle).unknown)||(a.road_miles??a.distance_miles??Infinity)-(b.road_miles??b.distance_miles??Infinity));
 if(park.ferryPark){const activity={name:'Isle Royale ferry day trip (schedule and tickets unconfirmed)',duration_minutes:660,official_url:'https://www.nps.gov/isro/planyourvisit/isle-royale-queen-iv.htm',must_see:true};return {park,groupedParks:[park.ferryPark],ferryPark:park.ferryPark,nights:2,campground:fits[0]||null,activities:[activity],options:[activity],notes:(provisionalCamp?'Mainland campground candidate; 30-road-mile limit not verified. ':'Mainland campground near mapped ferry gateway. ' )+'Confirm terminal location, ferry sailing, tickets and campsite fit before booking.',roadDistancePending:provisionalCamp};}
 const selectedCampground=fits[0]||null;
 const interests=model.basics.interests||[];const match=a=>interests.some(x=>new RegExp(x.pattern,'i').test([a.name,a.attraction_type,a.description].filter(Boolean).join(' ')));
 let activities=[];try{if(park.id)activities=(knownSights??await parkSights(park,C.point(park))).slice().sort((a,b)=>Number(sightPriority(a)>2)-Number(sightPriority(b)>2)||Number(match(b))-Number(match(a))||sightPriority(a)-sightPriority(b)).slice(0,10);}catch(e){(model.accommodationNotices??=[]).push(park.name+': activity lookup failed; campground selection retained.');}
 if(!selectedCampground)(model.accommodationNotices??=[]).push(park.name+': campground search found '+camps.length+' catalog and '+discovered.length+' eligible mapped candidates; '+outside.length+' eligible outside catalog candidates.');
 if(!activities.length&&park.id)(model.accommodationNotices??=[]).push(park.name+': no verified individual activities in catalog yet; stay length requires review.');
 return {park,nights:1,campground:selectedCampground,activities:activities.slice(0,5),options:activities,roadDistancePending:provisionalCamp,notes:(provisionalCamp?'Campground candidate: 30-road-mile limit not verified. ':'')+(park.metadata?.coverage_status==='inventory_record_needs_agency_validation'?'Park inventory record: confirm official access and details before booking.':'')};
}
function roadInaccessiblePark(p){
 return /isle royale|dry tortugas|channel islands|mackinac (island|state park)/i.test(p?.name||'')||p?.metadata?.road_access===false||p?.metadata?.vehicle_access===false;
}
function accommodationIssue(s,vehicle){
 if(s.draft||s.nights<=0||s.attractionOnly)return '';
 if(roadInaccessiblePark(s.park))return 'Park is not accessible by private road vehicle; replace this overnight destination.';
 if(s.addressOnly)return '';
 if(!s.campground)return 'No campground selected for '+s.nights+' night(s).';
 if(roadInaccessiblePark(s.campground)||/\b(backcountry|walk[- ]in|hike[- ]in|boat[- ]in)\b/i.test(s.campground.name||''))return 'Campground appears not to have road access. Choose a vehicle-accessible campground.';
 if(!C.fit(s.campground,vehicle).ok)return 'Campground does not fit the selected vehicle.';
 return '';
}
function stopPoint(s){return s.campground?.latitude!=null&&s.campground?.longitude!=null?C.point(s.campground):C.point(s.park);}
function sequenceStops(stops,start,end,anchorParkId=null){const remaining=[...stops],ordered=[];let current=start;if(anchorParkId){const index=remaining.findIndex(s=>s.park?.id===anchorParkId);if(index>=0){const anchor=remaining.splice(index,1)[0];ordered.push(anchor);current=stopPoint(anchor);}}while(remaining.length){remaining.sort((a,b)=>{const score=s=>C.miles(current,stopPoint(s))*1.3+C.miles(stopPoint(s),end)*.15;return score(a)-score(b);});const next=remaining.shift();ordered.push(next);current=stopPoint(next);}return ordered;}
function changed(){model.legacyRoutingUnchanged=false;model.route=null;model.routePending=true;geometry=null;dirty=true;}
async function leaflet(){if(window.L)return window.L;if(!document.querySelector('[data-npt-leaflet]')){const css=el('link',null,{rel:'stylesheet',href:'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css','data-npt-leaflet':''});document.head.append(css);}await new Promise((resolve,reject)=>{const s=el('script',null,{src:'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'});s.onload=resolve;s.onerror=()=>reject(Error('Map could not load. Your itinerary remains editable.'));document.head.append(s);});return window.L;}
const expandedStops=new WeakSet();
function tripDate(offset){if(!model.basics.date)return 'Day '+(offset+1);const d=new Date(model.basics.date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toLocaleDateString(undefined,{month:'short',day:'numeric',timeZone:'UTC'});}
function costLabel(s){return s.nightlyCost==null?'Not entered':new Intl.NumberFormat(undefined,{style:'currency',currency:s.costCurrency||'USD',maximumFractionDigits:0}).format(s.nightlyCost*s.nights)+' '+(s.costCurrency||'USD');}
const resolvedStops=()=>model.stops.filter(s=>!s.draft);
const stopName=s=>s.campground?.name||s.park?.name||'New stop — choose a place';
let draggedStop=null,focusStop=null;
function gapFor(s){const i=model.stops.indexOf(s),before=model.stops.slice(0,i).filter(x=>!x.draft),after=model.stops.slice(i+1).filter(x=>!x.draft),prev=before.at(-1),next=after[0];return {from:prev?{name:stopName(prev),point:stopPoint(prev)}:model.basics.start,to:next?{name:stopName(next),point:stopPoint(next)}:model.basics.end,legIndex:before.length};}
async function moveStop(s,to){const from=model.stops.indexOf(s);if(from<0||to<0||to>=model.stops.length||from===to)return;const old=resolvedStops();model.stops.splice(from,1);model.stops.splice(to,0,s);if(old.some((x,i)=>resolvedStops()[i]!==x))changed();else dirty=true;focusStop=s;await render();}
function dragStop(s,article,order){article._nptStop=s;const handle=btn('⠿',()=>say('Drag this handle to another row, or use the up and down arrows.'));handle.className='np-drag-handle';handle.draggable=false;handle.setAttribute('aria-label','Drag to reorder '+stopName(s));handle.title='Drag to reorder; or use the arrow buttons';handle.onpointerdown=e=>{if(busy)return;e.preventDefault();draggedStop=s;handle.setPointerCapture(e.pointerId);handle.classList.add('np-dragging');};handle.onpointermove=e=>{if(draggedStop!==s)return;const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('.np-list-stop');root?.querySelectorAll('.np-drop-before,.np-drop-after').forEach(x=>x.classList.remove('np-drop-before','np-drop-after'));if(target&&target!==article){const after=e.clientY>target.getBoundingClientRect().top+target.getBoundingClientRect().height/2;target.classList.add(after?'np-drop-after':'np-drop-before');}};handle.onpointerup=e=>{if(draggedStop!==s)return;const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('.np-list-stop'),from=model.stops.indexOf(s);draggedStop=null;handle.classList.remove('np-dragging');root?.querySelectorAll('.np-drop-before,.np-drop-after').forEach(x=>x.classList.remove('np-drop-before','np-drop-after'));if(!target||target===article)return;const index=model.stops.indexOf(target._nptStop);if(index<0)return;const after=e.clientY>target.getBoundingClientRect().top+target.getBoundingClientRect().height/2;let to=index+(after?1:0);if(from<to)to--;run(()=>moveStop(s,to));};order.prepend(handle);}
async function removeItineraryStop(s){
 const index=model.stops.indexOf(s);if(index<0)return;
 const name=stopName(s),reserved=s.campground?.reserved||s.campground?.legacy?.reserved;
 if(reserved&&!window.confirm('Remove '+name+' from this itinerary? This will not cancel your actual campground reservation.'))return;
 if(!s.draft)dismissPlace(name);
 model.stops.splice(index,1);expandedStops.delete(s);focusStop=model.stops[index]||model.stops[index-1]||null;
 if(s.draft)dirty=true;else changed();
 await render();
 say(s.draft?'Empty stop removed.':name+' removed. Select Incorporate changes to review the remaining days and driving route.');
}
function quickDeleteStop(s){
 const button=btn('×',()=>run(()=>removeItineraryStop(s)));
 button.classList.add('np-quick-delete');button.setAttribute('aria-label','Delete stop: '+stopName(s));button.title='Delete stop';return button;
}
async function addBlankStop(index=0){if(model.stops.length>=100)throw Error('Limit reached: 100 stops.');if(!Number.isInteger(index)||index<0||index>model.stops.length)throw Error('Choose a position from Stop 1 through Stop '+(model.stops.length+1)+'.');const s={draft:true,kind:'campground',nights:1,activities:[],options:[],notes:''};model.stops.splice(index,0,s);expandedStops.add(s);dirty=true;focusStop=s;await render();}
function roadSamples(coords,targets){let total=0;const d=[0];for(let i=1;i<coords.length;i++){total+=C.miles(coords[i-1],coords[i]);d.push(total);}return targets.map(t=>coords[d.findIndex(x=>x>=total*t)]||coords.at(-1));}
function draftEditor(s,host){
 const gap=gapFor(s);
 host.append(el('strong',gap.from.name+' → '+gap.to.name),el('p','Suggestions follow this row’s position in the itinerary.',{class:'np-muted'}));
 const kind=select([['national_park','National park'],['state_park','State park'],['campground','Campground'],['attraction','Attraction / must-see site'],['address','Specific address']],s.kind);
 kind.setAttribute('aria-label','New stop type');
 kind.onchange=()=>run(async()=>{s.kind=kind.value;dirty=true;focusStop=s;await render();});
 host.append(field('What kind of stop?',kind));
 if(['national_park','state_park'].includes(s.kind)){
  const result=el('div',null,{class:'np-gap-results','aria-live':'polite'}),term=input('search','',{placeholder:'Search park name',autocomplete:'off'}),search=btn('Search parks',()=>run(()=>findParks(false))),near=btn('Find parks near this route',()=>run(()=>findParks(true)));
  async function findParks(byRoute){
   result.replaceChildren(el('p','Finding parks…'));let q=db().from('npt_parks').select('id,name,region,designation,latitude,longitude,official_url,metadata').not('latitude','is',null).not('longitude','is',null);
   q=s.kind==='national_park'?q.in('designation',['national_park','national_park_canada']):q.eq('designation','state_park');
   if(!byRoute){const name=term.value.trim();if(name.length<2)throw Error('Enter at least two letters of the park name.');q=q.ilike('name','%'+name.replace(/[%_]/g,'')+'%');}
   else{const a=gap.from.point,b=gap.to.point;const margin=1.5;q=q.gte('latitude',Math.min(a[0],b[0])-margin).lte('latitude',Math.max(a[0],b[0])+margin).gte('longitude',Math.min(a[1],b[1])-2).lte('longitude',Math.max(a[1],b[1])+2);}
   const rows=await query(q.order('name').limit(byRoute?1000:60));const score=p=>C.miles(gap.from.point,C.point(p))+C.miles(C.point(p),gap.to.point)-C.miles(gap.from.point,gap.to.point);
   const candidates=rows.filter(p=>!byRoute||score(p)<=80).sort((a,b)=>compareParkPriority(a,b)||score(a)-score(b)).slice(0,20);
   result.replaceChildren();if(!candidates.length)result.append(el('p','No matching mapped parks. Try a different search.'));
   for(const p of candidates){const card=el('div',null,{class:'np-result'});card.append(el('strong',p.name),el('p',[p.region,parkPriority(p)<6?'P'+parkPriority(p):'Unassessed',roadInaccessiblePark(p)?'Separate non-road access required':null].filter(Boolean).join(' · ')),link('Park details',placeDetailsUrl(p)),btn('Add park',()=>run(()=>fillDraft(s,p)),true));result.append(card);}
  }
  term.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();search.click();}};
  host.append(field('Find a park by name',term),search,near,result);
 }else if(s.kind==='address'){
  const address=locationField('Address for new stop');
  host.append(address.box,btn('Use this address',()=>run(async()=>{
   const x=address.get();
   if(!x)throw Error('Find and select an address or map pin first.');
   await fillDraft(s,{name:x.name,latitude:x.point[0],longitude:x.point[1]});
  })));
 }else{
  const result=el('div',null,{class:'np-gap-results','aria-live':'polite'});
  const actions=el('div',null,{class:'np-stop-search-actions',role:'group','aria-label':'Where to find a stop'});
  const choices=[
   ['previous','← Near previous',gap.from.name,'Find a stop near '+gap.from.name],
   ['between','Find suggestions','Between stops','Find suggestions between '+gap.from.name+' and '+gap.to.name],
   ['next','Near next →',gap.to.name,'Find a stop before '+gap.to.name]
  ];
  for(const [mode,label,subtitle,accessibleLabel] of choices){
   const action=btn(label,()=>run(async()=>{
    for(const other of actions.children)other.setAttribute('aria-pressed',String(other===action));
    await suggestGap(s,result,mode);
   }),mode==='between');
   action.append(el('small',subtitle));
   action.setAttribute('aria-label',accessibleLabel);
   action.setAttribute('aria-pressed','false');
   actions.append(action);
  }
  host.append(actions,result);
 }
 host.append(btn('Remove empty row',()=>run(async()=>{model.stops.splice(model.stops.indexOf(s),1);dirty=true;await render();})));
}
async function fillDraft(s,place){if(['national_park','state_park'].includes(s.kind)){if(roadInaccessiblePark(place))throw Error('This park requires separate non-road access. Select a road-accessible park; ferry excursion planning is not yet supported.');const planned=await createStop(place);if(!planned.campground)throw Error('No suitable campground found near '+place.name+'. Choose another park or add a campground separately.');const spare=Math.max(1,model.basics.days-C.buildTrip({...model,stops:resolvedStops()}).length);const schedule=activitySchedule(planned,spare,model.basics.pace);Object.assign(s,planned,{nights:schedule.nights,activities:schedule.activities,activityDays:schedule.days});delete s.draft;expandedStops.add(s);changed();focusStop=s;await render();say('Park and campground added. Select Incorporate changes to review driving and duration.');return;}if(C.buildTrip({...model,stops:resolvedStops()}).length+s.nights>120)throw Error('This stop would exceed 120 days. Reduce other nights first.');s.park={id:null,name:place.name,latitude:place.latitude,longitude:place.longitude,official_url:place.official_url};s.campground=s.kind==='campground'?place:null;s.activities=s.kind==='attraction'?[place]:[];s.options=[...s.activities];if(s.kind==='attraction')s.nights=0;delete s.draft;expandedStops.add(s);changed();focusStop=s;await render();say('Stop added. Select Recalculate trip when you finish editing.');}
async function stopSuggestionCandidates(points,kind,radius,excluded){
 const jobs=points.flatMap(p=>kind==='campground'
  ?[campsNear(p,radius),mappedCampgrounds(p,radius)]
  :[attractionCandidates(p,radius)]);
 const outcomes=await Promise.allSettled(jobs),candidates=[];
 for(const outcome of outcomes){
  if(outcome.status!=='fulfilled')continue;
  for(const c of outcome.value){
   if(excluded.has(c.name.toLowerCase())||kind==='campground'&&!validOvernightBreak(c,model.basics.vehicle))continue;
   if(!candidates.some(x=>x.name.toLowerCase()===c.name.toLowerCase()&&C.miles(C.point(x),C.point(c))<.5))candidates.push(c);
  }
 }
 return {candidates,unavailable:outcomes.every(x=>x.status==='rejected'),partial:outcomes.some(x=>x.status==='rejected')};
}
async function routingData(suffix,valid){let error;for(const base of ['https://routing.openstreetmap.de/routed-car','https://router.project-osrm.org']){try{const d=await json(base+suffix);if(d.code==='Ok'&&valid(d))return d;throw Error('No usable routing response');}catch(e){error=e;}}throw error;}
async function gapOptions(gap,kind,excluded=new Set()){
 const routeData=await routingData('/route/v1/driving/'+[gap.from.point,gap.to.point].map(p=>p[1]+','+p[0]).join(';')+'?overview=full&geometries=geojson',d=>d.routes?.[0]?.geometry?.coordinates?.length);const direct=routeData.routes?.[0];if(!direct)throw Error('No road route found between these stops. Choose an address instead.');
 const coords=direct.geometry.coordinates.map(p=>[p[1],p[0]]),preferredDistance=model.basics.hours!=null?model.basics.hours*45:(model.basics.distance??270),preferred=Math.min(.75,Math.max(.25,preferredDistance/(direct.distance/1609.344))),samples=roadSamples(coords,[...new Set([.2,.35,.5,preferred,.65,.8])].sort((a,b)=>a-b));
 const {candidates,unavailable,partial}=await stopSuggestionCandidates(samples,kind,kind==='campground'?40:50,excluded);
 const targetMiles=Math.min(model.basics.hours!=null?model.basics.hours*45:(model.basics.distance??270),direct.distance/1609.344/2);candidates.sort((a,b)=>{const score=c=>Math.abs(C.miles(gap.from.point,C.point(c))-targetMiles)+2*(C.miles(gap.from.point,C.point(c))+C.miles(C.point(c),gap.to.point)-C.miles(gap.from.point,gap.to.point));return (kind==='attraction'?sightPriority(a)-sightPriority(b):0)||score(a)-score(b);});candidates.length=Math.min(candidates.length,24);
 if(!candidates.length)return {choices:[],unavailable,partial,direct};
 const pts=[gap.from.point,...candidates.map(C.point),gap.to.point];let table=null;try{table=await routingData('/table/v1/driving/'+pts.map(p=>p[1]+','+p[0]).join(';')+'?sources=0;'+candidates.map((_,i)=>i+1).join(';')+'&destinations='+candidates.map((_,i)=>i+1).join(';')+';'+(pts.length-1)+'&annotations=distance,duration',d=>d.distances?.length&&d.durations?.length);}catch{}
 let choices=candidates.map((c,i)=>{const a=table?.distances?.[0]?.[i],b=table?.distances?.[i+1]?.[candidates.length];return {c,a,b,firstSeconds:table?.durations?.[0]?.[i],secondSeconds:table?.durations?.[i+1]?.[candidates.length],extra:a!=null&&b!=null?Math.max(0,a+b-direct.distance):null};});choices.sort((a,b)=>{const score=x=>x.extra==null?Infinity:x.extra/1609.344*2+Math.abs(x.a/1609.344-targetMiles);return score(a)-score(b);});
 if(!choices.some(x=>[x.a,x.b,x.firstSeconds,x.secondSeconds].every(Number.isFinite))){const checked=await Promise.allSettled(candidates.slice(0,8).map(async c=>{const points=[gap.from.point,C.point(c),gap.to.point];const d=await routingData('/route/v1/driving/'+points.map(p=>p[1]+','+p[0]).join(';')+'?overview=false',v=>v.routes?.[0]?.legs?.length===2);const [a,b]=d.routes[0].legs;return {c,a:a.distance,b:b.distance,firstSeconds:a.duration,secondSeconds:b.duration,extra:Math.max(0,a.distance+b.distance-direct.distance)};}));choices=checked.filter(x=>x.status==='fulfilled').map(x=>x.value);}
 return {choices,partial,direct};
}
async function nearbyStopOptions(anchor,kind,mode,excluded){
 const {candidates,unavailable,partial}=await stopSuggestionCandidates([anchor.point],kind,30,excluded);
 if(!candidates.length)return {choices:[],unavailable,partial};
 const distance=c=>C.miles(anchor.point,C.point(c));
 candidates.sort((a,b)=>distance(a)-distance(b));
 const shortlist=candidates.slice(0,50);
 const pts=[anchor.point,...shortlist.map(C.point)];
 const indices=shortlist.map((_,i)=>i+1).join(';');
 const fromPrevious=mode==='previous';
 const coords=pts.map(p=>p[1]+','+p[0]).join(';');
 const table=await json('https://routing.openstreetmap.de/routed-car/table/v1/driving/'+coords+
  '?sources='+(fromPrevious?'0':indices)+'&destinations='+(fromPrevious?indices:'0')+'&annotations=distance');
 if(!Array.isArray(table.distances))throw Error('Driving distances are unavailable.');
 const choices=shortlist.map((c,i)=>({
  c,meters:fromPrevious?table.distances[0]?.[i]:table.distances[i]?.[0]
 })).filter(x=>Number.isFinite(x.meters)&&x.meters<=30*1609.344);
 choices.sort((a,b)=>a.meters-b.meters||(kind==='attraction'?sightPriority(a.c)-sightPriority(b.c):0));
 return {choices,unavailable,partial};
}
async function suggestGap(s,host,mode='between'){
 const gap=gapFor(s),kind=s.kind,between=mode==='between';
 const anchor=mode==='previous'?gap.from:gap.to;
 const excluded=new Set(resolvedStops().flatMap(stop=>[stop.park?.name,stop.campground?.name])
  .filter(Boolean).map(name=>name.toLowerCase()));
 host.replaceChildren(el('p',between?'Finding suggestions along this driving leg…':'Finding suggestions near '+anchor.name+'…'));
 try{
  const {choices,direct,partial,unavailable}=between
   ?await gapOptions(gap,kind,excluded):await nearbyStopOptions(anchor,kind,mode,excluded);
  if(!choices.length){
   host.replaceChildren(el('p',unavailable?'Search services are unavailable. Try again or choose Address.'
    :between?'No matching mapped places found along this route.':'No matching places found within 30 driving miles of '+anchor.name+'.'));
   return;
  }
  const heading=between?gap.from.name+' → '+gap.to.name+' · '+Math.round(direct.distance/1609.344)+' road miles without this stop.'
   :'Within 30 driving miles of '+anchor.name+' · closest first';
  host.replaceChildren(el('p',heading));
  if(partial)host.append(el('small','Some search sources were unavailable.'));
  for(const {c,a,b,extra,meters} of choices.slice(0,12)){
   const card=el('div',null,{class:'np-result'});
   const road=between
    ?extra==null?'Road comparison unavailable.':Math.round(a/1609.344)+' mi from '+gap.from.name+' · '+Math.round(b/1609.344)+' mi to '+gap.to.name+' · '+Math.round(extra/1609.344)+' extra mi'
    :Math.round(meters/1609.344)+' road mi '+(mode==='previous'?'from ':'to ')+anchor.name;
   card.append(el('h4',c.name),el('p',road));
   if(kind==='campground')card.append(el('p',C.fit(c,model.basics.vehicle).label+' · '+C.hookups(c)));
   card.append(link('Place details',placeDetailsUrl(c)),btn('Use this '+(kind==='campground'?'campground':'attraction'),()=>run(()=>fillDraft(s,c))));
   host.append(card);
  }
  host.append(link('Map data © OpenStreetMap contributors','https://www.openstreetmap.org/copyright'));
 }catch{
  host.replaceChildren(el('p',between?'Could not load suggestions along this driving leg. Try a nearby search or choose Address.'
   :'Could not check driving distances near '+anchor.name+'. Try again or choose Address.'));
 }
}

function dismissPlace(name){
 const key=name.toLowerCase();
 model.dismissedPlaces=[...new Set([...(model.dismissedPlaces||[]),key])];
}
function driveLoad(meters,seconds,basics){
 return basics.hours!=null?seconds/3600/basics.hours:basics.distance!=null?meters/1609.344/basics.distance:0;
}
function driveExceptionKey(basics,stops,index){
 const from=index===0?basics.start.point:stopPoint(stops[index-1]),to=index===stops.length?basics.end.point:stopPoint(stops[index]);
 return JSON.stringify([from,to,basics.hours??null,basics.distance??null]);
}
function exceedsDriveLimits(meters, seconds, basics){
 return driveLoad(meters,seconds,basics)>1;
}
function reviewedStop(place,kind){
 return {park:{name:place.name,latitude:place.latitude,longitude:place.longitude,region:place.region},
  campground:kind==='campground'?place:null,nights:kind==='campground'?1:0,
  activities:kind==='attraction'?[place]:[],options:kind==='attraction'?[place]:[],notes:'',attractionOnly:kind==='attraction',kind};
}
function priorityDecisionPanel(anchors,basics,proceed,back){
 const panel=el('section',null,{class:'np-search'});panel.append(el('h3','Which destinations should anchor your trip?'),el('p','Requested: '+basics.days+' days. Select the parks you want to include, then choose your planning priority.'));
 const required=requiredParks(basics),supported=p=>!roadInaccessiblePark(p)||/isle royale/i.test(p.name);
 const isRequired=p=>required.some(q=>sameRequiredPark(p,q));
 const parkChoices=anchors.map(p=>{const check=input('checkbox');check.checked=true;if(isRequired(p)){check.disabled=true;check.dataset.boundary='true';}const row=el('div',null,{class:'np-result'}),label=el('label',null,{class:'np-check'});label.append(check,el('strong',p.name+' · P'+parkPriority(p)+' · '+(roadInaccessiblePark(p)?'separate transport':suggestedParkNights(p,basics)+' suggested night(s)')+(isRequired(p)?' · Required':'')));row.append(label,el('p',roadInaccessiblePark(p)?(/isle royale/i.test(p.name)?'Copper Harbor ferry day trip; reserve two mainland nights and confirm sailing.':'Separate transportation required; automatic transport planning unavailable.'):'Road-accessible destination.'),link('Park details',placeDetailsUrl(p)));panel.append(row);return {p,check};});
 panel.append(el('h4','Planning priority'));
 const strategies=[{label:'Include all selected parks if possible',type:'all'},...anchors.map(p=>({label:'Prioritize '+p.name,type:'park',p})),{label:'Road-accessible destinations only',type:'road'}];
 const choices=strategies.map((s,i)=>{const radio=input('radio',String(i),{name:'priority-strategy'});radio.checked=i===0;const label=el('label',null,{class:'np-check'});label.append(radio,s.label);panel.append(label);return radio;});
 const update=()=>{const strategy=strategies[choices.findIndex(x=>x.checked)];if(strategy?.type==='park'){const item=parkChoices.find(x=>sameRequiredPark(x.p,strategy.p));if(item)item.check.checked=true;}if(strategy?.type==='road'){for(const x of parkChoices)if(roadInaccessiblePark(x.p)&&!isRequired(x.p))x.check.checked=false;}};
 choices.forEach(x=>x.onchange=update);
 parkChoices.forEach(x=>x.check.onchange=()=>{const strategy=strategies[choices.findIndex(r=>r.checked)];if((strategy?.type==='park'&&sameRequiredPark(strategy.p,x.p)&&!x.check.checked)||(strategy?.type==='road'&&roadInaccessiblePark(x.p)&&x.check.checked))choices[0].checked=true;});
 const error=el('p','',{role:'alert',class:'np-warning',hidden:''});
 const progress=el('div',null,{class:'np-proposal-progress',hidden:'',role:'status','aria-live':'polite','data-np-progress':''});
 progress.append(el('span',null,{class:'np-proposal-spinner','aria-hidden':'true'}),el('span','Evaluating selected parks…',{'data-np-progress-text':''}));
 const showError=message=>{error.textContent=message;error.hidden=!message;};
 panel.append(el('p','Unchecked parks are excluded for this proposal. A priority park is considered first; other checked parks remain candidates if they fit.',{class:'np-muted'}),error,progress);
 const build=btn('Build proposal',()=>run(async()=>{
 showError('');const strategy=strategies[choices.findIndex(x=>x.checked)];const chosen=parkChoices.filter(x=>x.check.checked).map(x=>x.p);
 if(!chosen.length){showError('Select at least one park.');return;}
 if(chosen.some(p=>!supported(p))){showError('A selected park needs unsupported transport. Uncheck it or edit required destinations.');return;}
 if(strategy.type==='road'&&chosen.some(roadInaccessiblePark)){showError('A required park needs separate transportation. Choose another strategy.');return;}
 const decisions=anchors.map(p=>({p,choice:!chosen.some(q=>sameRequiredPark(p,q))?'skip':strategy.type==='park'&&!sameRequiredPark(p,strategy.p)&&!isRequired(p)&&!roadInaccessiblePark(p)?'auto':'prefer'}));
 progress.hidden=false;panel.setAttribute('aria-busy','true');build.textContent='Building proposal…';say('Evaluating selected parks and route requirements…');
 try{await proceed(decisions);}catch(e){showError(e.message||'Unable to build proposal.');}
 finally{progress.hidden=true;panel.removeAttribute('aria-busy');build.textContent='Build proposal';}
 }),true);panel.append(build,btn('Back',back));return panel;
}
// Known ferry gateway: operator and NPS confirm the address; dock coordinates from Marinas.com.
async function ferryAnchor(p){
 if(!/isle royale/i.test(p.name))return p;
 const latitude=47+28/60+14.16/3600,longitude=-(87+53/60+21.11/3600);
 return {...p,name:'Copper Harbor ferry gateway',latitude,longitude,metadata:{...p.metadata,priority_tier:'P1',road_access:true,vehicle_access:true,gateway_address:'14 Waterfront Landing, Copper Harbor, MI 49918',gateway_source:'https://www.nps.gov/isro/planyourvisit/directions.htm',gateway_coordinate_source:'https://marinas.com/view/marina/z4cxql_Isle_Royale_Ferry_Dock_Copper_Harbor_MI_United_States'},ferryPark:p};
}
function statePriorityAnchors(groups,required=[]){
 const anchors=[];
 for(const g of groups){
  const parks=g.parks.filter(p=>p.latitude!=null&&p.longitude!=null);
  const national=parks.filter(p=>parkPriority(p)===1);
  const fallback=[...parks].filter(p=>parkPriority(p)<=5).sort(compareParkPriority)[0];
  for(const p of national.length?national:fallback?[fallback]:[])if(!anchors.some(q=>sameRequiredPark(p,q)))anchors.push(p);
 }
 for(const p of required)if(!anchors.some(q=>sameRequiredPark(p,q)))anchors.push(p);
 return anchors;
}
function estimateAnchorDays(basics,parks,distance){
 if(parks.some(roadInaccessiblePark))return null;
 const remaining=[...parks],ordered=[];let current=basics.start.point;
 while(remaining.length){remaining.sort((a,b)=>C.miles(current,C.point(a))-C.miles(current,C.point(b)));const p=remaining.shift();ordered.push(p);current=C.point(p);}
 const pts=[basics.start.point,...ordered.map(C.point),basics.end.point];
 return 1+parks.reduce((n,p)=>n+suggestedParkNights(p,basics),0)+pts.slice(1).reduce((n,p,i)=>n+Math.max(0,Math.ceil(C.miles(pts[i],p)*1.5/Math.max(25,distance))-1),0);
}
async function durationReplan(host,decisions=null){
 const original=model,basics=original.basics,oldStops=original.stops;
 const regions=requiredRegions(basics);
 if(!regions.length&&!requiredParks(basics).length){host.hidden=false;host.replaceChildren(el('h3','Rebuild itinerary'),el('p','Add required states or parks under Trip parameters before rebuilding the itinerary.'));return;}
 host.hidden=false;host.replaceChildren(el('h3','Rebuilding priority-based itinerary'),el('p','Checking high-priority parks, campground fit and road routes…'));
 const locked=oldStops.filter(s=>s.campground?.legacy?.reserved||s.campground?.reserved||s.selectedCamp||s.addressOnly||s.attractionOnly||requiredParks(basics).some(p=>sameRequiredPark(p,s.park)));
 const draft={...original,stops:JSON.parse(JSON.stringify(locked)),route:null,accommodationNotices:[]};
 const distance=basics.hours?basics.hours*45:basics.distance||250;
 const groups=await Promise.all(regions.map(async region=>({region,parks:await parksInState(region,null,true)})));
 const catalog=[...new Map(groups.flatMap(g=>g.parks).concat(requiredParks(basics)).map(p=>[p.id||p.name,p])).values()];
 await loadActivityProfiles(catalog,basics);
 const required=requiredParks(basics),anchors=statePriorityAnchors(groups,required),special=anchors.filter(roadInaccessiblePark),anchorDays=estimateAnchorDays(basics,anchors,distance),anchorConflict=anchorDays===null||anchorDays>basics.days;
 const optional=catalog.filter(p=>parkPriority(p)<=3&&!roadInaccessiblePark(p)&&!required.some(q=>sameRequiredPark(p,q))).sort((a,b)=>compareParkPriority(a,b)||C.miles(basics.start.point,C.point(a))-C.miles(basics.start.point,C.point(b))).slice(0,12);
 if(!decisions&&anchorConflict){host.replaceChildren(priorityDecisionPanel(anchors,basics,d=>durationReplan(host,d),()=>{host.hidden=true;}));host.scrollIntoView({block:'start'});return;}
 const selected=decisions===null&&!anchorConflict?anchors.filter(p=>!roadInaccessiblePark(p)): (decisions||[]).filter(x=>x.choice==='prefer'&&!roadInaccessiblePark(x.p)).map(x=>x.p);
 const excursion=(decisions||[]).filter(x=>x.choice==='prefer'&&roadInaccessiblePark(x.p)).map(x=>x.p);
 const skipped=(decisions||[]).filter(x=>x.choice==='skip').map(x=>x.p);
 const filteredGroups=groups.map(g=>({...g,parks:g.parks.filter(p=>!skipped.some(q=>sameRequiredPark(p,q))||required.some(q=>sameRequiredPark(p,q)))}));
 const preferred=await Promise.all([...new Map([...required,...selected,...excursion].filter(p=>!roadInaccessiblePark(p)||/isle royale/i.test(p.name)).map(p=>[p.id||p.name,p])).values()].map(ferryAnchor));
 draft.priorityAnchors=preferred;const plan=planRegions(filteredGroups,basics,distance,basics.tripType,preferred);if(plan.infeasible){if(decisions)throw Error(plan.notices[0]);host.replaceChildren(el('p',plan.notices[0],{class:'np-warning'}));return;}
 try{
  model=draft;
  for(const p of plan.chosen){if(draft.stops.length>=basics.days-1)break;if(draft.stops.some(s=>sameRequiredPark(s.park,p)))continue;await addParkAsBaseOrStop(p);}
  for(const region of missingRegions(basics,draft.stops)){
   const candidates=(filteredGroups.find(g=>g.region.code===region.code)?.parks||[]).filter(p=>!draft.stops.some(s=>[s.park,...(s.groupedParks||[])].some(q=>sameRequiredPark(p,q))));
   for(const p of [...candidates].sort((a,b)=>compareParkPriority(a,b)||C.miles(basics.start.point,C.point(a))-C.miles(basics.start.point,C.point(b))).slice(0,8)){
    if(!missingRegions(basics,draft.stops).some(x=>x.code===region.code)||draft.stops.length>=basics.days-1)break;await addParkAsBaseOrStop(p);
   }
  }
  if(!draft.stops.length)throw Error('No compatible overnight destinations found.');
  draft.stops=sequenceStops(draft.stops,basics.start.point,basics.end.point);
  await completeInitialProposal();
  await fillRemainingDays(filteredGroups.flatMap(g=>g.parks));
  for(const s of draft.stops){const old=locked.find(x=>x.reservationId&&x.reservationId===s.reservationId);if(old&&(old.campground?.legacy?.reserved||old.campground?.reserved))s.nights=old.nights;}
  draft.route=await calculateRoute(basics,draft.stops);
 }finally{model=original;}
 const days=C.buildTrip(draft).length,missing=missingDestinations(basics,draft.stops),issues=draft.route.legs.filter(l=>exceedsDriveLimits(l.distance,l.duration,basics)).length;
 const oldDays=C.buildTrip(original).length;
 host.replaceChildren(el('h3','Replace itinerary with revised plan'),el('p','Current itinerary: '+oldDays+' days → Requested: '+basics.days+' days → Proposed: '+days+' days. '+(days<basics.days?(basics.days-days)+' unallocated days. ':days>basics.days?(days-basics.days)+' days over target. ':'Duration target met. ')+issues+' driving issues.'));
 const missedPreferred=selected.filter(p=>!draft.stops.some(s=>[s.park,...(s.groupedParks||[])].some(q=>sameRequiredPark(p,q))));
 const problems=[...missing.map(p=>'Required destination missing: '+p.name),...missedPreferred.map(p=>'Selected priority park missing: '+p.name),...excursion.filter(p=>!draft.stops.some(s=>s.ferryPark&&sameRequiredPark(s.ferryPark,p))).map(p=>p.name+': no mainland accommodation and transport proposal found.'),...draft.stops.map(s=>accommodationIssue(s,basics.vehicle)).filter(Boolean),...(days>basics.days?['Proposed duration exceeds target.']:[])];
 if(problems.length)host.append(el('p','Cannot replace itinerary: '+problems.join(' · '),{class:'np-warning'}));
 const apply=btn('Replace itinerary — '+days+' days',()=>run(async()=>{if(model!==original||!host.isConnected)throw Error('The itinerary changed. Recalculate again.');if(problems.length)throw Error(problems.join(' · '));if(days<basics.days&&!window.confirm('Apply with '+(basics.days-days)+' unallocated days?'))return;model=draft;model.durationReplan=false;model.routePending=false;model.legacyRoutingUnchanged=false;geometry=draft.route.geometry;dirty=true;planningBaseline=planningSnapshot(model);await render();say('Itinerary replaced: '+oldDays+' → '+days+' days. Review the updated stops and click Save.');}),true);
 apply.disabled=problems.length>0;
 host.append(apply);
 const table=el('table'),head=el('tr');for(const h of ['Park / destination','Campground','Nights','Priority'])head.append(el('th',h));table.append(head);
 for(const s of draft.stops){const row=el('tr');for(const value of [s.park.name,s.campground?.name||'Day visit / address',String(s.nights),s.transit?'Transit':parkPriority(s.park)<6?'P'+parkPriority(s.park):'Unassessed'])row.append(el('td',value));table.append(row);}host.append(table);
 if(missing.length)host.append(el('p','Required destinations not met: '+missing.map(p=>p.name).join(', '),{class:'np-warning'}));
 if(draft.stops.some(s=>s.ferryPark))host.append(el('p','Ferry excursion is provisional: confirm seasonal sailing, ticket availability and RV campsite fit before booking.',{class:'np-warning'}));
 if(plan.notices.length)host.append(el('p',plan.notices.join(' '),{class:'np-muted'}));if(draft.accommodationNotices.length)host.append(el('p',draft.accommodationNotices.join(' ')));
 host.append(btn('Revise destination priorities',()=>run(()=>durationReplan(host))),btn('Cancel — keep existing itinerary',()=>{host.hidden=true;}));host.scrollIntoView({block:'start'});
}
// Fast review: keep the edited itinerary and recalculate only its route. No optional searches.
function reviewDayGap(m=model){return m.basics.days-(1+m.stops.filter(s=>!s.draft).reduce((n,s)=>n+Number(s.nights||0),0));}
function reviewDriveIssues(m=model){
 const stops=m.stops.filter(s=>!s.draft);
 return (m.route?.legs||[]).map((leg,index)=>({leg,index,key:driveExceptionKey(m.basics,stops,index)})).filter(x=>exceedsDriveLimits(x.leg.distance,x.leg.duration,m.basics)&&!(m.ignoredDriveLegs||[]).includes(x.key));
}
function adoptReviewedRoute(nextRoute){
 model.route=nextRoute;model.routePending=false;model.legacyRoutingUnchanged=false;geometry=nextRoute.geometry;dirty=true;
 model.ignoredDriveLegs=(model.ignoredDriveLegs||[]).filter(key=>nextRoute.legs.some((leg,i)=>driveExceptionKey(model.basics,model.stops,i)===key&&exceedsDriveLimits(leg.distance,leg.duration,model.basics)));
 if(reviewDayGap()===0)model.durationReplan=false;
 planningBaseline=planningSnapshot(model);
}
function revisedPlanMessage(){
 const gap=reviewDayGap(),drives=reviewDriveIssues().length,missing=missingDestinations(model.basics,model.stops).length,accommodation=model.stops.filter(s=>accommodationIssue(s,model.basics.vehicle)||s.roadDistancePending).length;
 const issues=[gap>0?gap+' day'+(gap===1?'':'s')+' available':gap<0?(-gap)+' day'+(gap===-1?'':'s')+' over target':'',drives?drives+' driving '+(drives===1?'leg needs':'legs need')+' attention':'',missing?missing+' required destination'+(missing===1?' missing':'s missing'):'',accommodation?accommodation+' accommodation '+(accommodation===1?'issue':'issues'):''].filter(Boolean);
 return issues.length?'Revised plan: '+issues.join(' · ')+'. Review the highlighted items below.':'Revised plan meets the requested duration with no unresolved checked issues.'+((model.ignoredDriveLegs||[]).length?' Accepted driving exceptions remain.':'')+' Save when ready.';
}
async function reviewTrip(host){
 if(model.stops.some(s=>s.draft))throw Error('Finish or remove the empty stop rows before recalculating.');
 if(!model.stops.length)throw Error('Add a stop before recalculating.');
 const current=model;
 say('Recalculating your revised itinerary…');let next;
 try{
  next=await calculateRoute(current.basics,current.stops);
  if(!next||next.legs?.length!==current.stops.length+1||next.legs.some(l=>!Number.isFinite(l.distance)||!Number.isFinite(l.duration)))throw Error('Incomplete road route.');
 }catch(e){
  if(model!==current)return;
  model.route=null;model.routePending=true;geometry=null;dirty=true;await render();
  say('Road route could not be recalculated. Your edits are retained; retry Incorporate changes. '+(e.message||''));return;
 }
 if(model!==current)return;
 adoptReviewedRoute(next);await render();say(revisedPlanMessage());
}
function validOvernightBreak(c,vehicle){
 return c&&C.fit(c,vehicle).ok&&!roadInaccessiblePark(c)&&!/\b(backcountry|walk[- ]in|hike[- ]in|boat[- ]in|group (?:site|camp))\b/i.test(c.name||'');
}
function rankedLegBreaks(choices,basics){
 return choices.filter(x=>validOvernightBreak(x.c,basics.vehicle)&&[x.a,x.b,x.firstSeconds,x.secondSeconds].every(Number.isFinite)&&!exceedsDriveLimits(x.a,x.firstSeconds,basics)&&!exceedsDriveLimits(x.b,x.secondSeconds,basics))
 .sort((a,b)=>Number(C.fit(a.c,basics.vehicle).unknown)-Number(C.fit(b.c,basics.vehicle).unknown)||(a.a+a.b)-(b.a+b.b)||Math.max(driveLoad(a.a,a.firstSeconds,basics),driveLoad(a.b,a.secondSeconds,basics))-Math.max(driveLoad(b.a,b.firstSeconds,basics),driveLoad(b.b,b.secondSeconds,basics)));
}
async function applyLegBreak(index,choice,expectedKey){
 const current=model,stops=resolvedStops(),basics=current.basics;
 if(current.stops.some(s=>s.draft)||current.routePending||driveExceptionKey(basics,stops,index)!==expectedKey)throw Error('The route changed. Incorporate changes and try again.');
 if(reviewDayGap()<1||stops.length>=100)throw Error('Free at least one night and keep the trip under 100 stops before inserting a campground.');
 if(!rankedLegBreaks([choice],basics).length||stops.some(s=>s.campground?.name?.toLowerCase()===choice.c.name.toLowerCase()))throw Error('Choose a different eligible campground.');
 const stop=reviewedStop(choice.c,'campground');stop.transit=true;stop.notes='Overnight break added to meet driving preferences.';
 const trial=stops.slice();trial.splice(index,0,stop);
 say('Verifying both revised driving legs…');const route=await calculateRoute(basics,trial);
 if(model!==current)return;
 if(route.legs.length!==trial.length+1||route.legs.slice(index,index+2).some(l=>!Number.isFinite(l.distance)||!Number.isFinite(l.duration)||exceedsDriveLimits(l.distance,l.duration,basics)))throw Error('This campground no longer meets both drive limits. Select another option.');
 current.stops=trial;adoptReviewedRoute(route);focusStop=stop;await render();say('Added '+choice.c.name+'. '+revisedPlanMessage());
}
async function showLegFix(index,panel){
 const current=model,stops=resolvedStops(),basics=current.basics,leg=current.route?.legs?.[index];if(!leg||current.routePending||!exceedsDriveLimits(leg.distance,leg.duration,basics))return;
 panel.hidden=false;const key=driveExceptionKey(basics,stops,index),from=index?{name:stopName(stops[index-1]),point:stopPoint(stops[index-1])}:basics.start,to=index<stops.length?{name:stopName(stops[index]),point:stopPoint(stops[index])}:basics.end;
 const heading=el('strong',from.name+' → '+to.name);const closeButton=btn('Close',()=>{panel.hidden=true;});
 const actions=el('div',null,{class:'np-inline'});actions.append(btn('Insert stop manually',()=>run(()=>addBlankStop(index===stops.length?current.stops.length:current.stops.indexOf(stops[index])))),btn('Accept driving exception',()=>run(async()=>{if(model!==current)return;current.ignoredDriveLegs=[...new Set([...(current.ignoredDriveLegs||[]),key])];dirty=true;await render();say('Driving exception accepted. '+revisedPlanMessage());})),closeButton);
 panel.replaceChildren(heading,el('p',Math.round(leg.distance/1609.344)+' mi · '+(leg.duration/3600).toFixed(1)+' hr'),actions);
 if(current.stops.some(s=>s.draft)||reviewDayGap()<1||stops.length>=100){panel.append(el('p','No available night to add a driving break. Reduce another stay, increase trip duration, or accept the driving exception.'));return;}
 const result=el('div',null,{class:'np-leg-options'});result.append(el('p','Finding a campground that fits both driving legs…',{role:'status'}));panel.insertBefore(result,actions);
 const excluded=new Set([...stops.flatMap(s=>[stopName(s),s.park?.name]),...(current.dismissedPlaces||[])].filter(Boolean).map(n=>n.toLowerCase()));
 try{
  const found=await gapOptions({from,to},'campground',excluded);if(model!==current||!panel.isConnected)return;
  const choices=rankedLegBreaks(found.choices,basics).slice(0,4);result.replaceChildren();
  if(!choices.length){result.append(el('p',found.unavailable||found.partial?'No verified break found; some search services were unavailable. Try again or insert a stop manually.':'No campground was verified that meets both drive limits. Insert a stop manually or adjust your driving preferences.'));return;}
  const card=(choice,best)=>{const box=el('div',null,{class:'np-leg-option'});box.append(el('strong',(best?'Recommended: ':'')+choice.c.name),el('span',Math.round(choice.a/1609.344)+' mi / '+(choice.firstSeconds/3600).toFixed(1)+' hr, then '+Math.round(choice.b/1609.344)+' mi / '+(choice.secondSeconds/3600).toFixed(1)+' hr'),el('small',campgroundFacts(choice.c,basics.vehicle)+' · Adds 1 night'),btn('Add this stop',()=>run(()=>applyLegBreak(index,choice,key)),true),link('Campground details',placeDetailsUrl(choice.c)));return box;};
  result.append(card(choices[0],true));if(choices.length>1){const others=el('details');others.append(el('summary','Other suitable options ('+(choices.length-1)+')'));for(const choice of choices.slice(1))others.append(card(choice,false));result.append(others);}
 }catch(e){result.replaceChildren(el('p','Campground search unavailable. Try again or insert a stop manually.'));}
}
function appendLegAction(drive,leg,index,panel){
 if(!leg||!exceedsDriveLimits(leg.distance,leg.duration,model.basics))return;
 const key=driveExceptionKey(model.basics,resolvedStops(),index),accepted=(model.ignoredDriveLegs||[]).includes(key);
 if(accepted){drive.append(el('small','Exception accepted',{class:'np-muted'}),btn('Undo',()=>run(async()=>{model.ignoredDriveLegs=(model.ignoredDriveLegs||[]).filter(k=>k!==key);dirty=true;await render();})));return;}
 const button=btn('Resolve',()=>run(async()=>{if(!panel.hidden){panel.hidden=true;return;}await showLegFix(index,panel);}));button.classList.add('np-resolve-leg');button.setAttribute('aria-label','Resolve driving leg '+(index+1));drive.append(button);
}
// Optional detailed review is still available, but is never the default after editing.
async function detailedReviewTrip(host){
 if(model.stops.some(s=>s.draft))throw Error('Finish or remove the empty stop rows before recalculating.');
 if(!model.stops.length)throw Error('Add a stop before recalculating.');
 const current=model, stops=[...model.stops], basics=model.basics;
 host.hidden=false;
 host.replaceChildren(el('h3','Incorporate changes'),el('p','Checking every driving leg and planned stop…',{role:'status'}));
 host.scrollIntoView({block:'nearest'});
 const blocked=stops.some(s=>roadInaccessiblePark(s.park)&&s.nights>0);let reviewedRoute;try{reviewedRoute=blocked?{legs:[]}:await calculateRoute(basics,stops);}catch{reviewedRoute={legs:[]};}
 const locations=[basics.start,...stops.map(s=>({name:stopName(s),point:stopPoint(s)})),basics.end];
 const groups=[];
 const existing=new Set(stops.flatMap(s=>[stopName(s),s.park?.name,...s.activities.map(a=>a.name)]).filter(Boolean).map(n=>n.toLowerCase()));
 for(const name of model.dismissedPlaces||[])existing.add(name);
 reviewedRoute.legs.forEach((leg,index)=>{
  const from=locations[index],to=locations[index+1];
  const legLabel=from.name+' → '+to.name;
  const summary=Math.round(leg.distance/1609.344)+' miles · '+(leg.duration/3600).toFixed(1)+' hours';
  if(exceedsDriveLimits(leg.distance,leg.duration,basics)){
   groups.push({kind:'campground',index,title:'Break up '+legLabel,summary,exceptionKey:driveExceptionKey(basics,stops,index),
    load:async()=>{
     const result=await gapOptions({from,to},'campground',existing);
     const fits=({a,b,firstSeconds,secondSeconds})=>[a,b,firstSeconds,secondSeconds].every(Number.isFinite)&&
      !exceedsDriveLimits(a,firstSeconds,basics)&&!exceedsDriveLimits(b,secondSeconds,basics);
     result.choices.sort((a,b)=>Number(fits(b))-Number(fits(a)));
     return result;
    }});
  }else if(leg.distance>=40*1609.344){
   groups.push({kind:'sightStop',index,title:'Must-see stops along '+legLabel,summary,
    load:async()=>{
     const result=await gapOptions({from,to},'attraction',existing);
     result.choices=result.choices.filter(({c,a,b,firstSeconds,secondSeconds})=>
      sightPriority(c)<=2&&[a,b,firstSeconds,secondSeconds].every(Number.isFinite)&&
      !exceedsDriveLimits(a+b,firstSeconds+secondSeconds,basics))
      .sort((a,b)=>sightPriority(a.c)-sightPriority(b.c)||a.extra-b.extra);
     return result;
    }});
  }
 });
 stops.forEach((s,index)=>{
  const issue=accommodationIssue(s,basics.vehicle);
  if(issue){
   groups.push({kind:'stay',index,title:'Accommodation required: '+s.park.name,summary:issue,mandatory:true,
    load:async()=>{
     if(roadInaccessiblePark(s.park))return {choices:[]};
     const center=C.point(s.park),camps=await campsNear(center,30),fit=c=>!existing.has(c.name.toLowerCase())&&C.fit(c,basics.vehicle).ok&&!roadInaccessiblePark(c);
     const inside=camps.filter(c=>fit(c)&&s.park.id&&c.park_id===s.park.id&&c.metadata?.park_relationship!=='outside');
     const outside=await mappedRoadDistances(camps.filter(c=>fit(c)&&!inside.includes(c)),center,30);
     return {choices:[...inside,...outside].slice(0,4).map(c=>({c,nearby:true}))};
    }});
  }
  if(s.nights>0&&!roadInaccessiblePark(s.park)){
   const target=recommendedStay(s,basics.pace);
   if(s.nights>target){
    groups.push({kind:'duration',index,title:'Review stay length at '+stopName(s),summary:s.nights+' nights planned · '+target+' night(s) supported by current activities. '+(s.activities.length?'Review estimated sightseeing time.':'No sightseeing activities selected. Catalog coverage may be incomplete.')+(s.manualNights||s.campground?.legacy?.reserved?' Existing manual or reserved stay: retain unless you intentionally change it.':''),target,load:async()=>({choices:[]})});
   }
   groups.push({kind:'activity',index,title:'Must-see attractions at or near '+s.park.name,
    load:async()=>({choices:(await parkSights(s.park,stopPoint(s)))
     .filter(c=>!existing.has(c.name.toLowerCase())).slice(0,3).map(c=>({c,nearby:true}))})});
  }
 });
 for(let start=0;start<groups.length;start+=3){
  const batch=groups.slice(start,start+3);
  await Promise.all(batch.map(async group=>{
   try{group.result=await group.load();}catch{group.result={choices:[],unavailable:true};}
  }));
 }
 // Discover extra overnight destinations along existing legs, ranked by park appeal.
 const missingRequired=missingRegions(basics,stops),missingSpecific=missingParks(basics,stops);const potentialDays=Math.max(missingRequired.length,missingSpecific.length,basics.days-(1+stops.reduce((n,s)=>n+s.nights,0)))+groups.filter(g=>g.kind==='duration').reduce((n,g)=>n+stops[g.index].nights-g.target,0);
 if(potentialDays>0){
  const regions=[...new Set([...requiredRegions(basics).map(s=>s.code),...requiredParks(basics).flatMap(p=>String(p.region||'').split(',').map(x=>x.trim())),...stops.map(s=>s.park?.region)].filter(x=>typeof x==='string'&&/^[A-Z]{2}$/.test(x)))];
  if(regions.length||missingSpecific.length){
   try{
    const regional=regions.length?await query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url,metadata').in('region',regions).in('designation',['national_park','state_park']).not('latitude','is',null).not('longitude','is',null).limit(1000)):[];
    const parks=[...missingSpecific,...regional.filter(p=>!missingSpecific.some(q=>sameRequiredPark(p,q)))];
    const highPriority=parks.filter(p=>parkPriority(p)<=3&&!stops.some(s=>[s.park,...(s.groupedParks||[])].some(q=>sameRequiredPark(p,q)))).sort((a,b)=>compareParkPriority(a,b)||C.miles(basics.start.point,C.point(a))-C.miles(basics.start.point,C.point(b)));
    for(const p of highPriority){
     groups.push({kind:'priorityReview',title:p.name+' · P'+parkPriority(p),summary:roadInaccessiblePark(p)?'Separate transportation required. '+(/isle royale/i.test(p.name)?'Consider a mainland RV campground near Copper Harbor or Houghton and a ferry excursion. Ferry planning is not yet automated.':'Non-road access requires a separate plan.'):'High-priority destination. May require changing the existing route or replacing lower-priority stops.',result:{choices:[]},park:p});
    }

    const bias=p=>(missingSpecific.some(q=>sameRequiredPark(p,q))?10000:0)+(missingRequired.some(s=>parkInState(p,s))?1000:0)+parkPriorityBonus(p);
    const candidates=parks.filter(p=>(missingSpecific.some(q=>sameRequiredPark(p,q))||!existing.has(p.name.toLowerCase()))&&!/isle royale|dry tortugas|channel islands|mackinac (island|state park)/i.test(p.name)&&(!p.metadata?.coverage_status||p.metadata.coverage_status!=='inventory_record_needs_agency_validation'||/\bstate park\b/i.test(p.name))).map(p=>{
     const point=C.point(p);let best=null;
     for(let i=0;i<locations.length-1;i++){const a=C.miles(locations[i].point,point),b=C.miles(point,locations[i+1].point),extra=a+b-C.miles(locations[i].point,locations[i+1].point);if(!best||extra<best.extra)best={index:i,extra,a,b};}
     return {p,...best};
    }).filter(x=>missingSpecific.some(q=>sameRequiredPark(x.p,q))||x.extra<=45&&Math.min(x.a,x.b)<=100).sort((a,b)=>Number(missingSpecific.some(q=>sameRequiredPark(b.p,q)))-Number(missingSpecific.some(q=>sameRequiredPark(a.p,q)))||Number(missingRequired.some(s=>parkInState(b.p,s)))-Number(missingRequired.some(s=>parkInState(a.p,s)))||compareParkPriority(a.p,b.p)||a.extra-b.extra).slice(0,16);
    const suggestions=[];
    for(const x of candidates){
     try{
      const s=await createStop(x.p);
      if(!s.campground||existing.has(s.campground.name.toLowerCase()))continue;
      if(!missingSpecific.some(q=>sameRequiredPark(x.p,q))&&parkPriority(x.p)!==1&&!s.options.some(importantSight))continue;
      const trial=[...stops];trial.splice(x.index,0,s);
      const route=await calculateRoute(basics,trial);
      if([route.legs[x.index],route.legs[x.index+1]].some(l=>!l||exceedsDriveLimits(l.distance,l.duration,basics)))continue;
      const schedule=activitySchedule(s,potentialDays,basics.pace);s.nights=schedule.nights;s.activities=schedule.activities;
      suggestions.push({...x,s,route});
      if(suggestions.length>=4)break;
     }catch{}
    }
    for(const x of suggestions)groups.push({kind:'destination',index:x.index,title:x.p.name,summary:(parkPriority(x.p)<6?'P'+parkPriority(x.p):'Unassessed')+' · '+x.s.nights+' night(s) · '+x.s.campground.name+' · '+x.s.activities.map(a=>a.name).join(', '),stop:x.s,result:{choices:[]}});
   }catch{}
  }
 }
 if(model!==current||!host.isConnected)return;
 host.replaceChildren(el('h3','Review changes to incorporate'),el('p',
  'Checked '+reviewedRoute.legs.length+' driving legs, including the final drive, and '+stops.length+' stops. Select any options you want to apply.'));
 const budget=el('div',null,{class:'np-review-budget'});host.append(budget);
 const categories=[['Accommodation required',['stay']],['Driving issues',['campground']],['Campground stays',['duration']],['High-priority destinations & trade-offs',['priorityReview']],['Nearby additions',['destination']],['Attractions & activities',['activity','sightStop']]];
 const panels=new Map();
 for(const [label,kinds] of categories){const panel=el('details',null,{class:'np-review-category'});panel.open=false;panel.append(el('summary',label));host.append(panel);for(const kind of kinds)panels.set(kind,panel);}
 const previewDays=()=>{let days=1+stops.reduce((n,s)=>n+s.nights,0);for(const g of groups){if(g.kind==='duration'&&g.shorten?.checked){const s=stops[g.index],added=groups.filter(a=>a.kind==='activity'&&a.index===g.index).flatMap(a=>(a.inputs||[]).filter(i=>i.radio.checked).map(i=>i.c));days-=s.nights-Math.min(s.nights,recommendedStay({...s,activities:[...s.activities,...added]},basics.pace));}if(g.kind==='campground'&&g.inputs?.some(i=>i.radio.checked))days++;if(g.kind==='destination'&&g.include?.checked)days+=g.stop.nights;if(g.kind==='stay'&&g.remove?.checked)days-=stops[g.index].nights;}return days;};
 const updateBudget=()=>{const days=previewDays(),delta=basics.days-days;budget.textContent='Requested: '+basics.days+' days · Proposed: '+days+' days · '+(delta>0?delta+' days remaining':delta<0?(-delta)+' days over target':'Target met');};
 host.addEventListener('change',updateBudget);
 for(const [i,group] of groups.entries()){
  const {choices,unavailable,partial}=group.result;
  if(!choices.length&&['activity','sightStop'].includes(group.kind)&&!unavailable)continue;
  const section=el('section',null,{class:'np-result'});section.append(el('h4',group.title));
  if(group.summary)section.append(el('p',group.summary));
  if(partial)section.append(el('p','Some search sources were unavailable.'));
  if(group.kind==='stay'&&group.mandatory){
   const remove=input('checkbox');remove.checked=false;group.remove=remove;const label=el('label',null,{class:'np-check'});label.append(remove,' Remove this stop and recover '+stops[group.index].nights+' night(s)');section.append(label);
   if(roadInaccessiblePark(stops[group.index].park))section.append(el('p','Choose a different road-accessible destination. A separate ferry excursion requires its own mainland accommodation and transport plan.'));
  }
  if(group.kind==='campground'){
   const pending=input('radio','',{name:'npt-review-'+i}),ignore=input('radio','ignore',{name:'npt-review-'+i});
   const accepted=(current.ignoredDriveLegs||[]).includes(group.exceptionKey);
   pending.checked=!accepted;ignore.checked=accepted;group.ignore=ignore;group.pending=pending;
   const pendingLabel=el('label',null,{class:'np-check'}),ignoreLabel=el('label',null,{class:'np-check'});
   pendingLabel.append(pending,' Leave unresolved');ignoreLabel.append(ignore,' Ignore — accept this driving leg as an exception');
   section.append(pendingLabel,ignoreLabel);
  }
  if(group.kind==='priorityReview'){
   if(group.park&&!roadInaccessiblePark(group.park))section.append(btn('Prioritize in full trip rebuild',()=>run(async()=>{model.basics.requiredParks=[...requiredParks(model.basics).filter(p=>!sameRequiredPark(p,group.park)),group.park];dirty=true;await durationReplan(host);})),link('Park details',placeDetailsUrl(group.park)));
   else if(group.park)section.append(btn('Review special-access options',()=>run(()=>durationReplan(host))),link('Park details',placeDetailsUrl(group.park)));
   else section.append(el('p','Use Add stop → Attraction if available in the catalog; do not treat this as a verified campground.'));
  }else if(group.kind==='destination'){
   const include=input('checkbox');include.checked=false;group.include=include;const label=el('label',null,{class:'np-check'});label.append(include,' Add this park and campground stay');section.append(label);
  }else if(group.kind==='duration'){
   const shorten=input('checkbox');shorten.checked=false;
   const label=el('label',null,{class:'np-check'});label.append(shorten,' Reduce to '+group.target+' night(s) and free '+(stops[group.index].nights-group.target)+' day(s)');
   section.append(label,el('p','Keep the stay unchanged if you prefer leisure time or have a reservation.'));group.shorten=shorten;
  }else if(!choices.length){
   section.append(el('p',unavailable?'Search unavailable. Try recalculating again.':'No suitable catalog or mapped candidates were found.'));
  }else{
   if(group.kind!=='campground'){const keep=input('radio','',{name:'npt-review-'+i,checked:''});keep.checked=true;const skip=el('label',null,{class:'np-check'});skip.append(keep,' Leave as planned');section.append(skip);}
   for(const choice of choices.slice(0,4)){
    const {c,a,b,extra,firstSeconds,secondSeconds}=choice;
    const radio=input('radio',c.name,{name:'npt-review-'+i});
    const label=el('label',null,{class:'np-check'});label.append(radio,' '+c.name);
    const option=el('div',null,{class:'np-result'});option.append(label);
    if(extra!=null&&Number.isFinite(firstSeconds)&&Number.isFinite(secondSeconds)){
     option.append(el('p',Math.round(a/1609.344)+' mi / '+(firstSeconds/3600).toFixed(1)+' hr, then '+
      Math.round(b/1609.344)+' mi / '+(secondSeconds/3600).toFixed(1)+' hr · '+Math.round(extra/1609.344)+' added road mi'+
      (exceedsDriveLimits(a,firstSeconds,basics)||exceedsDriveLimits(b,secondSeconds,basics)?' · Still exceeds a driving limit':'')));
    }else if(!choice.nearby)option.append(el('p','Road comparison unavailable.'));
    else option.append(el('p',Math.round(C.miles(stopPoint(stops[group.index]),C.point(c)))+' mi straight-line from the stop'));
    if(['campground','stay'].includes(group.kind))option.append(el('p',[campgroundFacts(c,basics.vehicle),group.kind==='campground'?'Adds one night':'Keeps the planned nights'].join(' · ')));
    else option.append(el('p',[c.npt_parks?.name,c.category,visitMinutes(c)!=null?visitMinutes(c)+' min estimated visit':'Visit duration unconfirmed',group.kind==='sightStop'?'No overnight stay':null].filter(Boolean).join(' · ')||'Visit duration unconfirmed'));
    option.append(link('Place details',placeDetailsUrl(c)));
    section.append(option);
    (group.inputs??=[]).push({radio,c});
   }
  }
  (panels.get(group.kind)||host).append(section);
 }
 for(const panel of new Set(panels.values()))if(!panel.querySelector('section'))panel.remove();
 updateBudget();
 if(!host.querySelector('section'))host.append(el('p','No additions are proposed for the current route and stops.'));
 const buttons=el('div',null,{class:'np-actions'});
 buttons.append(btn('Apply selected changes',()=>run(async()=>{
  const revised=stops.map(s=>({...s,activities:[...s.activities],options:[...s.options||[]]}));
  const insertions=new Map(),picked=new Set();
  for(const group of groups){
   const selected=group.inputs?.find(item=>item.radio.checked)?.c;
   if(!selected)continue;
   const key=selected.name.toLowerCase();
   if(picked.has(key))throw Error('Select '+selected.name+' only once.');
   picked.add(key);
   if(group.kind==='campground'||group.kind==='sightStop')insertions.set(group.index,reviewedStop(selected,group.kind==='sightStop'?'attraction':'campground'));
   else if(group.kind==='stay'){
    revised[group.index].campground=selected;
    revised[group.index].nightlyCost=null;
   }
   else{
    revised[group.index].activities.push(selected);
    if(!revised[group.index].options.some(a=>a.id===selected.id))revised[group.index].options.push(selected);
   }
  }
  for(const group of groups.filter(g=>g.kind==='duration'&&g.shorten?.checked)){
   const s=revised[group.index];s.nights=Math.min(s.nights,recommendedStay(s,basics.pace));s.manualNights=true;
  }
  for(const g of groups.filter(g=>g.kind==='destination'&&g.include?.checked)){
   if(insertions.has(g.index))throw Error('Choose only one new stop per driving leg in this review.');
   const name=g.stop.campground.name.toLowerCase();if(picked.has(name))throw Error('Choose each campground only once.');picked.add(name);insertions.set(g.index,g.stop);
  }
  const removed=new Set(groups.filter(g=>g.kind==='stay'&&g.remove?.checked).map(g=>g.index));
  const proposed=[];
  revised.forEach((s,i)=>{if(insertions.has(i))proposed.push(insertions.get(i));if(!removed.has(i))proposed.push(s);});
  if(!proposed.length)throw Error('Keep or add at least one stop.');
  const unresolved=proposed.filter(s=>accommodationIssue(s,basics.vehicle));
  if(unresolved.length)throw Error('Resolve overnight accommodation for: '+unresolved.map(s=>s.park.name).join(', ')+'.');
  if(insertions.has(revised.length))proposed.push(insertions.get(revised.length));
  if(proposed.length>100||C.buildTrip({...current,stops:proposed}).length>120)throw Error('Select fewer overnight additions to stay within 100 stops and 120 days.');
  const proposedDays=C.buildTrip({...current,stops:proposed}).length;
  const missing=missingDestinations(basics,proposed);if(missing.length)throw Error('Include all required destinations before applying: '+missing.map(s=>s.name).join(', '));
  if(proposedDays>basics.days)throw Error('The proposed trip exceeds your '+basics.days+'-day target. Remove some additions or adjust the trip duration.');
  if(proposedDays<basics.days&&!window.confirm('This proposal is '+proposedDays+' days, leaving '+(basics.days-proposedDays)+' of your requested days unused. Apply anyway?'))return;
  const routingChanged=removed.size||!reviewedRoute.legs.length||insertions.size||groups.some(g=>g.kind==='stay'&&g.inputs?.some(i=>i.radio.checked));
  const nextRoute=routingChanged?await calculateRoute(basics,proposed):reviewedRoute;
  if(model!==current||!host.isConnected)return;
  const exceptions=new Set(current.ignoredDriveLegs||[]);
 for(const g of groups.filter(g=>g.kind==='campground')){exceptions.delete(g.exceptionKey);if(g.ignore?.checked)exceptions.add(g.exceptionKey);}
 model.ignoredDriveLegs=[...exceptions].filter(key=>nextRoute.legs.some((leg,i)=>driveExceptionKey(basics,proposed,i)===key&&exceedsDriveLimits(leg.distance,leg.duration,basics)));
 model.stops=proposed;model.route=nextRoute;model.routePending=false;model.legacyRoutingUnchanged=false;if(proposedDays===basics.days)model.durationReplan=false;
 planningBaseline=planningSnapshot(model);
  geometry=nextRoute.geometry;dirty=true;await render();
  const remaining=nextRoute.legs.filter((l,i)=>exceedsDriveLimits(l.distance,l.duration,basics)&&!model.ignoredDriveLegs.includes(driveExceptionKey(basics,proposed,i))).length;
  const unused=Math.max(0,basics.days-C.buildTrip(model).length);say('Recalculated draft. '+(remaining?remaining+' driving legs still exceed your preferences. ':'')+(unused?unused+' day(s) available for additional destinations. ':'')+'Save to keep these changes.');
 }),true),btn('Cancel review',()=>{host.hidden=true;host.replaceChildren();}));
 host.append(buttons);
}

async function completeInitialProposal(){
 const {basics,stops}=model;
 const excluded=new Set(stops.flatMap(s=>[stopName(s),...s.activities.map(a=>a.name)]).map(n=>n.toLowerCase()));
 const overnightBudget=basics.days-1;
 let route=await calculateRoute(basics,stops);
 const magnitude=(meters,seconds)=>driveLoad(meters,seconds,basics);
 const gapAt=index=>{
  const waypoint=s=>({name:stopName(s),point:stopPoint(s)});
  return {from:index?waypoint(stops[index-1]):basics.start,to:index<stops.length?waypoint(stops[index]):basics.end};
 };
 // Repeat after each batch so new legs are measured on the actual road route.
 for(let pass=0;pass<Math.min(12,overnightBudget);pass++){
  const room=Math.min(overnightBudget-stops.filter(s=>!s.attractionOnly).reduce((n,s)=>n+(s.ferryPark?2:1),0),100-stops.length);
  const longLegs=route.legs.map((l,index)=>({index,load:magnitude(l.distance,l.duration)}))
   .filter(l=>l.load>1).sort((a,b)=>b.load-a.load).slice(0,Math.max(0,Math.min(room,6)));
  if(room<=0||!longLegs.length)break;
  const searches=await Promise.allSettled(longLegs.map(async leg=>({
   ...leg,choices:(await gapOptions(gapAt(leg.index),'campground',excluded)).choices
  })));
  const additions=[];
  for(const result of searches){
   if(result.status!=='fulfilled')continue;
   const {index,load,choices}=result.value;
   const best=choices.filter(x=>[x.a,x.b,x.firstSeconds,x.secondSeconds].every(Number.isFinite)&&
    !excluded.has(x.c.name.toLowerCase()))
    .map(x=>({...x,load:Math.max(magnitude(x.a,x.firstSeconds),magnitude(x.b,x.secondSeconds))}))
    .filter(x=>x.load<load-1e-6)
    .sort((a,b)=>Number(a.load>1)-Number(b.load>1)||
     Number(C.fit(a.c,basics.vehicle).unknown)-Number(C.fit(b.c,basics.vehicle).unknown)||
     a.load-b.load||a.extra-b.extra)[0];
   if(!best)continue;
   excluded.add(best.c.name.toLowerCase());
   const stop=reviewedStop(best.c,'campground');
   stop.transit=true;stop.notes='Suggested overnight to break up a long drive.';
   additions.push({index,stop});
  }
  if(!additions.length){(model.accommodationNotices??=[]).push('Could not verify campground breaks for '+longLegs.length+' long driving leg(s). Check routing availability or review driving issues.');break;}
  const proposed=[...stops];
  for(const {index,stop} of additions.sort((a,b)=>b.index-a.index))proposed.splice(index,0,stop);
  route=await calculateRoute(basics,proposed);
  stops.splice(0,stops.length,...proposed);model.route=route;geometry=route.geometry;
 }

 const sightseeingLegs=route.legs.map((l,index)=>({l,index}))
  .filter(({l,index})=>l.distance>=40*1609.344&&magnitude(l.distance,l.duration)<=1&&
   (index===0||!stops[index-1].attractionOnly)&&(index===stops.length||!stops[index].attractionOnly))
  .slice(0,Math.min(5,100-stops.length));
 const sights=await Promise.allSettled(sightseeingLegs.map(async ({index})=>({
  index,choices:(await gapOptions(gapAt(index),'attraction',excluded)).choices
 })));
 const proposed=[...stops], additions=[];
 for(const result of sights){
  if(result.status!=='fulfilled')continue;
  const {index,choices}=result.value;
  const best=choices.filter(x=>sightPriority(x.c)<=2&&x.extra!=null&&x.extra<=25*1609.344&&
   [x.a,x.b,x.firstSeconds,x.secondSeconds].every(Number.isFinite)&&
   magnitude(x.a+x.b,x.firstSeconds+x.secondSeconds)<=1&&!excluded.has(x.c.name.toLowerCase()))
   .sort((a,b)=>sightPriority(a.c)-sightPriority(b.c)||a.extra-b.extra)[0];
  if(!best)continue;
  excluded.add(best.c.name.toLowerCase());
  const stop=reviewedStop(best.c,'attraction');
  stop.notes='Suggested must-see stop along the drive.';
  additions.push({index,stop});
 }
 if(additions.length){
  for(const {index,stop} of additions.sort((a,b)=>b.index-a.index))proposed.splice(index,0,stop);
  route=await calculateRoute(basics,proposed);
  stops.splice(0,stops.length,...proposed);
 }
 model.route=route;geometry=route.geometry;
}
function campgroundFacts(c,vehicle){
 const m=c.metadata||{};
 const amps=Array.isArray(m.electric_amps)?m.electric_amps.join('/'):m.electric_amps;
 const rate=m.campground_price_summary||(
  typeof m.campground_price_range==='string'?m.campground_price_range:null);
 const hookup=(name,value)=>name+' '+(value===true?'yes':value===false?'no':'unknown');
 const address=typeof m.address==='string'?m.address:null;
 const inventory=m.source_published_site_inventory;
 const sites=Number(inventory?.total)||null;
 const trailerLength=Number(c.max_trailer_length_ft),rvLength=Number(c.max_rv_length_ft);
 return [
  C.fit(c,vehicle).label,
  hookup('Electric',c.electric_hookups),hookup('Water',c.water_hookups),hookup('Sewer',c.sewer_hookups),
  amps?amps+' amp':null,rate||'Nightly rate unconfirmed',
  trailerLength>0?'Published trailer limit '+trailerLength+' ft':rvLength>0?'Largest RV sites up to '+rvLength+' ft; confirm selected site':null,
  sites?sites+' published sites':null,address,m.telephone||c.phone||null
 ].filter(Boolean).join(' · ');
}

async function render(){
 const scroll=root?.scrollTop||0,renderOp=op,renderModel=model,sharing=document.querySelector('#ownerShare');
 if(!status.isConnected)body.append(status);
 let routingError='';
 if(!model.route&&!model.routePending&&!resolvedStops().some(s=>roadInaccessiblePark(s.park)&&s.nights>0)){say('Calculating roads and driving distances…');try{await route(false);}catch(e){routingError=e.message;}}
 if(!root||op!==renderOp||model!==renderModel)return;
 resolvedStops().forEach(s=>{s.reservationId ||= crypto.randomUUID();});
 if(!planningBaseline)planningBaseline=planningSnapshot(model);
 editorResize?.disconnect();map?.remove();map=null;body.classList.add('np-editor-wrap');body.replaceChildren();const t=C.buildTrip({...model,stops:resolvedStops()}),summary=el('div',null,{class:'np-summary'});summary.append(el('strong',!editing&&!model.basics.name?'Unsaved trip':t.name),el('span',`Requested: ${model.basics.days??t.length} days · Planned: ${t.length} days · ${model.stops.length} stops`),el('span',model.basics.date?'Start date: '+new Date(model.basics.date+'T12:00:00Z').toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'}):'Start date: Not set',{class:'np-muted'}));
 const review=el('section',null,{class:'np-search',hidden:''});
 const tools=el('div',null,{class:'np-plan-tools'}),actions=el('div',null,{class:'np-actions'}),add=btn('+ Add stop',()=>{insert.hidden=!insert.hidden;if(!insert.hidden)position.focus();});add.classList.add('np-add-stop');const insert=el('div',null,{class:'np-add-control',hidden:''}),position=input('number',1,{min:1,max:model.stops.length+1,step:1,'aria-label':'New stop position'});insert.append(field('Position (1–'+(model.stops.length+1)+')',position),btn('Insert row',()=>run(async()=>{const n=Number(position.value);if(!Number.isInteger(n)||n<1||n>model.stops.length+1)throw Error('Enter a stop position from 1 to '+(model.stops.length+1)+'.');await addBlankStop(n-1);})),btn('Cancel',()=>{insert.hidden=true;position.value='1';add.focus();}));actions.append(add,insert,btn('Incorporate changes',()=>run(()=>reviewTrip(review))),btn('Recalculate entire trip',()=>run(async()=>{if(model.stops.some(s=>s.draft))throw Error('Finish or remove empty stop rows before rebuilding.');await durationReplan(review);} )),btn(editing?'Save changes':'Save trip',()=>run(save),true));tools.append(actions);
 const routeIssues=(model.route?.legs||[]).map((leg,index)=>{const miles=leg.distance/1609.344,hours=leg.duration/3600,reasons=[];if(!model.basics.hours&&model.basics.distance&&miles>model.basics.distance)reasons.push('over '+model.basics.distance+' mi preferred');if(model.basics.hours&&hours>model.basics.hours)reasons.push('over '+model.basics.hours+' hr limit');if(!reasons.length)return null;const stops=resolvedStops();if((model.ignoredDriveLegs||[]).includes(driveExceptionKey(model.basics,stops,index)))return null;const from=index===0?model.basics.start.name:stopName(stops[index-1]),to=index>=stops.length?(C.miles(model.basics.start.point,model.basics.end.point)<.01?'return to start':model.basics.end.name):stopName(stops[index]);return {index,miles,hours,reasons,from,to};}).filter(Boolean);
 const alertBox=el('div',null,{class:'np-limit-alert',role:'status'});if(routeIssues.length){alertBox.append(el('strong','⚠ '+routeIssues.length+' driving '+(routeIssues.length===1?'leg needs':'legs need')+' attention'),el('span',' — use Resolve on the highlighted row.'),btn('Go to first issue',()=>{root.querySelector('.np-resolve-leg')?.scrollIntoView({block:'center',behavior:'smooth'});root.querySelector('.np-resolve-leg')?.focus();}));}else alertBox.hidden=true;
 const toolbar=el('div',null,{class:'np-editor-toolbar'}),toolbarRow=el('div',null,{class:'np-editor-toolbar-row'});
 toolbarRow.append(summary,tools);toolbar.append(toolbarRow,status);
 const settings=el('div',null,{class:'np-editor-settings'});
 body.append(toolbar,settings,review);if(model.draftStatus==='incomplete'){const note=el('div',null,{class:'np-limit-alert'});note.append(el('strong','Saved draft — planning issues remain'),el('p',draftSaveIssues(model,resolvedStops()).join(' · ')||'Review and save again to update draft status.'));settings.append(note);}
 const changeList=planningChanges(planningBaseline,planningSnapshot(model));
 if(model.durationReplan&&!changeList.some(x=>x.label==='Duration'))changeList.push({label:'Duration',detail:'Revised duration needs a new plan',full:true});
 if(model.routePending&&!changeList.length)changeList.push({label:'Route edits',detail:'Driving route needs updating',full:false});
 if(changeList.length){
  const full=changeList.some(x=>x.full),box=el('section',null,{class:'np-change-advice','aria-label':'Planning recommendation'});
  box.append(el('h3','Changes to your trip'));const list=el('ul');for(const item of changeList)list.append(el('li',item.label+': '+item.detail));box.append(list);
  box.append(el('p',full?'Recommended: Recalculate entire trip — reconsider destinations and stays using your new requirements.':'Recommended: Incorporate changes — update the route and highlight only remaining issues.'));
  box.append(btn(full?'Recalculate entire trip':'Incorporate changes',()=>run(async()=>{if(full){if(model.stops.some(s=>s.draft))throw Error('Finish or remove empty stop rows before rebuilding.');await durationReplan(review);}else await reviewTrip(review);}),true));
  settings.append(box);
 }
 const absentRegions=missingDestinations(model.basics,resolvedStops());if(absentRegions.length){const notice=el('div',null,{class:'np-limit-alert'});notice.append(el('strong','⚠ Required destinations missing: '+absentRegions.map(s=>s.name).join(', ')),btn('Review destinations',()=>run(()=>durationReplan(review))));settings.append(notice);}const accommodationProblems=resolvedStops().filter(s=>accommodationIssue(s,model.basics.vehicle)||s.roadDistancePending);if(accommodationProblems.length){const notice=el('div',null,{class:'np-limit-alert'});notice.append(el('strong','⚠ '+accommodationProblems.length+' overnight accommodation issue(s)'),btn('Go to first issue',()=>{const b=root.querySelector('.np-resolve-accommodation');b?.scrollIntoView({block:'center',behavior:'smooth'});b?.focus();}));settings.append(notice);}
 say(model.routePending?'Route changes pending. Select Incorporate changes to review your edits and recalculate the route.':routingError?'Road routing unavailable: '+routingError+' Distances are not shown until a route is found.':'');
 if(editing&&sharing){
  const privacy=el('details',null,{class:'np-privacy-details'});
  privacy.append(el('summary','Privacy & Sharing'));sharing.style.display='block';privacy.append(sharing);
  settings.append(privacy);
 }
 settings.append(alertBox);
 const dayGap=reviewDayGap();
 if(dayGap!==0){const gapNotice=el('div',null,{class:'np-duration-notice'});gapNotice.append(el('strong',dayGap>0?dayGap+' day'+(dayGap===1?'':'s')+' available':(-dayGap)+' day'+(dayGap===-1?'':'s')+' over requested duration'));gapNotice.append(el('span',dayGap>0?(routeIssues.length?'Use the available time to resolve a highlighted driving leg.':'Add a stop or increase a stay if you wish.'):'Reduce nights or remove a stop.'));if(dayGap>0&&!routeIssues.length&&!model.routePending&&model.route)gapNotice.append(btn('Explore optional suggestions',()=>run(()=>detailedReviewTrip(review))));settings.append(gapNotice);}
 const params=el('details',null,{class:'np-trip-parameters'});params.open=parameterPanelOpen;params.addEventListener('toggle',()=>parameterPanelOpen=params.open);params.append(el('summary','Trip parameters'));params.append(el('p','Changes do not replace your itinerary until you review and accept a new plan.',{class:'np-muted'}));const parameterGrid=el('div',null,{class:'np-param-grid'}),distanceLimit=input('number',model.basics.distance,{min:25,max:600,step:1,'aria-label':'Preferred driving distance between stops in miles'}),hoursLimit=input('number',model.basics.hours??'',{min:1,max:14,step:.5,'aria-label':'Maximum driving hours per day'});const driveFields=el('div',null,{class:'np-param-grid'});driveFields.append(field('Maximum driving hours per day',hoursLimit),field('Preferred miles per day (optional)',distanceLimit));const startDate=input('date',model.basics.date);
 const duration=input('number',model.basics.days??t.length,{min:2,max:120,step:1,required:''});
 const tripName=input('text',model.basics.name||'',{placeholder:'Name when saving'});
 tripName.oninput=()=>{
  model.basics.name=tripName.value.trim();
  summary.querySelector('strong').textContent=model.basics.name||'Unsaved trip';
  dirty=true;
 };
 const dateField=field('Start date (optional)',startDate);dateField.append(btn('Clear date / use day numbers',()=>run(async()=>{model.basics.date='';dirty=true;await render();})));parameterGrid.append(field('Trip name',tripName),field('Duration (days)',duration),dateField);
 const stateNames='AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming'.split('|').map(x=>{const [code,name]=x.split(':');return {code,name};});
 const requiredBox=el('div',null,{class:'np-required-box'}),statePick=select([['','Choose state'],...stateNames.map(s=>[s.code,s.name])],'');
 const selectedDestinations=el('div',null,{class:'np-selected-destinations'});
 const stateAdd=btn('Add state',()=>run(async()=>{const s=stateNames.find(s=>s.code===statePick.value);if(!s)return;model.basics.requiredRegions=[...requiredRegions(model.basics).filter(x=>x.code!==s.code),s];dirty=true;await render();}));
 for(const s of requiredRegions(model.basics)){const row=el('div',null,{class:'np-selected-row'});row.append(el('span',s.name+' · State'),btn('Remove',()=>run(async()=>{model.basics.requiredRegions=requiredRegions(model.basics).filter(x=>x.code!==s.code);dirty=true;await render();})));selectedDestinations.append(row);}
 const parkKind=select([['national_park','National parks'],['state_park','State parks']],'national_park'),parkTerm=input('search','',{placeholder:'Search park name',autocomplete:'off'}),parkResults=el('div',null,{class:'np-location-results'});let parkSearchToken=0,parkSearchTimer;
 const searchRequiredParks=()=>{clearTimeout(parkSearchTimer);const token=++parkSearchToken,q=parkTerm.value.trim();parkResults.replaceChildren();if(q.length<2)return;parkSearchTimer=setTimeout(async()=>{try{let request=db().from('npt_parks').select('id,name,region,designation,latitude,longitude,official_url,metadata').ilike('name','%'+q.replace(/[%_]/g,'')+'%').not('latitude','is',null).not('longitude','is',null);request=parkKind.value==='national_park'?request.in('designation',['national_park','national_park_canada']):request.eq('designation','state_park');const rows=await query(request.order('name').limit(25));if(token!==parkSearchToken||!requiredBox.isConnected)return;for(const p of rows)parkResults.append(btn([p.name,p.region].filter(Boolean).join(' · '),()=>run(async()=>{model.basics.requiredParks=[...requiredParks(model.basics).filter(x=>!sameRequiredPark(x,p)),p];dirty=true;await render();})));if(!rows.length)parkResults.textContent='No mapped matches.';}catch{if(token===parkSearchToken)parkResults.textContent='Park search unavailable. Try again.';}},250);};
 parkTerm.oninput=searchRequiredParks;parkKind.onchange=searchRequiredParks;
 const destinationType=select([['state','State'],['national_park','National park'],['state_park','State park']],'state'),stateControls=el('div',null,{class:'np-param-add'}),parkControls=el('div',null,{class:'np-param-add'});stateControls.append(statePick,stateAdd);parkControls.append(parkTerm,parkResults);parkControls.hidden=true;destinationType.onchange=()=>{const isState=destinationType.value==='state';stateControls.hidden=!isState;parkControls.hidden=isState;if(!isState){parkKind.value=destinationType.value;searchRequiredParks();}};
 for(const p of requiredParks(model.basics)){const row=el('div',null,{class:'np-selected-row'});row.append(el('span',p.name+' · '+(p.designation==='state_park'?'State park':'National park')),btn('Remove',()=>run(async()=>{model.basics.requiredParks=requiredParks(model.basics).filter(x=>!sameRequiredPark(x,p));dirty=true;await render();})));selectedDestinations.append(row);}
 if(!selectedDestinations.childElementCount)selectedDestinations.append(el('p','No required destinations selected.',{class:'np-muted'}));requiredBox.append(selectedDestinations,field('Add a destination',destinationType),stateControls,parkControls);
 startDate.onchange=()=>run(async()=>{
  if(!startDate.checkValidity()){startDate.value=model.basics.date||'';throw Error('Enter a valid start date.');}
  model.basics.date=startDate.value;dirty=true;await render();
 });
 duration.onchange=()=>run(async()=>{
  const days=Number(duration.value);
  if(!duration.checkValidity()||!Number.isInteger(days)||days<2||days>120){duration.value=model.basics.days;throw Error('Enter a duration from 2 to 120 days.');}
  model.basics.days=days;model.durationReplan=true;dirty=true;await render();say('Duration changed. Select Incorporate changes to check the revised itinerary, or Recalculate entire trip for a new proposal.');
 });
 const advanced=el('details');advanced.append(el('summary','Advanced preferences'));const budget=input('number',model.basics.budget??'',{min:0,step:1}),pets=select([['','Not specified'],['yes','Traveling with pets'],['no','No pets']],model.basics.pets||''),safety=input('checkbox');safety.checked=Boolean(model.basics.safetyReview);const safetyLabel=el('label',null,{class:'np-check'});safetyLabel.append(safety,' Flag security information for manual review');advanced.append(field('Nightly campground budget (USD, optional)',budget),field('Pets (optional)',pets),safetyLabel,el('p','These preferences are saved for review. The catalog does not yet reliably verify prices, pet restrictions or security incident history; confirm them before booking.',{class:'np-muted'}));budget.onchange=()=>{if(budget.checkValidity()){model.basics.budget=budget.value===''?null:Number(budget.value);dirty=true;}};pets.onchange=()=>{model.basics.pets=pets.value;dirty=true;};safety.onchange=()=>{model.basics.safetyReview=safety.checked;dirty=true;};const paramSection=(number,title,description,content)=>{const s=el('section',null,{class:'np-param-section'});s.append(el('h3',number+'. '+title),el('p',description,{class:'np-muted'}),content);return s;};
 const routeInfo=el('div',null,{class:'np-param-route'}),routeStart=locationField('Starting point',model.basics.start),routeEnd=locationField('Ending point',model.basics.end),returnToStart=input('checkbox');
 returnToStart.checked=C.miles(model.basics.start.point,model.basics.end.point)<.001;routeEnd.box.hidden=returnToStart.checked;returnToStart.onchange=()=>routeEnd.box.hidden=returnToStart.checked;
 const returnLabel=el('label',null,{class:'np-check'});returnLabel.append(returnToStart,' Return to starting point');
 const vehicleType=select([['car','Car / SUV – tent camping'],['motorhome','Motorhome / camper van'],['trailer','Fifth wheel / travel trailer']],['fifthWheel','travelTrailer'].includes(model.basics.vehicle?.type)?'trailer':model.basics.vehicle?.type||'car'),rvLength=input('number',model.basics.vehicle?.rvLength??'',{min:1,max:100,step:.1}),rvField=field('RV / trailer length (ft)',rvLength);rvField.hidden=vehicleType.value==='car';vehicleType.onchange=()=>rvField.hidden=vehicleType.value==='car';
 routeInfo.append(routeStart.box,returnLabel,routeEnd.box,field('Vehicle type',vehicleType),rvField,btn('Apply route & vehicle',()=>run(async()=>{const start=routeStart.get(),end=returnToStart.checked?start:routeEnd.get();if(!start||!end)throw Error('Select valid starting and ending locations.');const length=Number(rvLength.value);if(vehicleType.value!=='car'&&(!rvLength.checkValidity()||!Number.isFinite(length)||length<1||length>100))throw Error('Enter RV length from 1 to 100 ft.');model.basics.start=start;model.basics.end=end;model.basics.vehicle={...model.basics.vehicle,type:vehicleType.value,rvLength:vehicleType.value==='car'?null:length};changed();parameterPanelOpen=true;await render();say('Route and vehicle updated. Select Incorporate changes or Recalculate entire trip.');})));
 
 const paramLayout=el('div',null,{class:'np-parameter-layout'});paramLayout.append(paramSection(1,'Trip basics','Name, length and optional departure date.',parameterGrid),paramSection(2,'Required destinations','Select states and specific parks to visit.',requiredBox),paramSection(3,'Route & vehicle','Edit starting point, ending point and camping equipment.',routeInfo),paramSection(4,'Driving preferences','Driving hours take priority over miles when both are entered.',driveFields));advanced.classList.add('np-param-section');paramLayout.append(advanced);params.append(paramLayout,el('p','Next: Incorporate changes keeps the existing itinerary. Recalculate entire trip builds a fresh proposal using all current parameters.',{class:'np-muted'}));distanceLimit.onchange=()=>run(async()=>{const value=distanceLimit.value===''?null:Number(distanceLimit.value);if(value===null&&!model.basics.hours||value!==null&&(!Number.isInteger(value)||value<25||value>600)){distanceLimit.value=model.basics.distance??'';throw Error('Enter a preferred distance from 25–600 miles, or set driving hours before leaving this blank.');}parameterPanelOpen=true;model.basics.distance=value;dirty=true;await render();say('Preferred distance updated. Review the highlighted driving legs.');});hoursLimit.onchange=()=>run(async()=>{const value=hoursLimit.value===''?null:Number(hoursLimit.value);if(value!==null&&(!Number.isFinite(value)||value<1||value>14||value*2%1)||value===null&&model.basics.distance==null){hoursLimit.value=model.basics.hours??'';throw Error('Enter a maximum from 1 to 14 hours in half-hour steps, or keep a preferred distance limit.');}parameterPanelOpen=true;model.basics.hours=value;dirty=true;await render();say('Maximum driving hours updated. Review the highlighted driving legs.');});settings.prepend(params);
 const layout=el('div',null,{class:'np-plan np-compact-plan'}),mapCol=el('div',null,{class:'np-map-column'}),mapBox=el('div',null,{class:'np-map','aria-label':'Proposed trip map'}),mapInfo=el('p','',{class:'np-muted'}),cards=el('div',null,{class:'np-stop-list'});mapCol.append(mapBox,mapInfo);layout.append(cards,mapCol);body.append(layout);
 const headers=el('div',null,{class:'np-list-grid np-list-heading'});
 const header=root.querySelector('.np-head'),editor=root;
 editor.classList.add('np-itinerary-editor');
 editorResize=new ResizeObserver(()=>{
  editor.style.setProperty('--np-editor-header-height',header.offsetHeight+'px');
  editor.style.setProperty('--np-editor-sticky-height',(header.offsetHeight+toolbar.offsetHeight)+'px');
 });
 editorResize.observe(header);editorResize.observe(toolbar);
 ['Park','Campground / stop','Dates','Nights','Stay cost','Drive from previous','Actions'].forEach(x=>headers.append(el('span',x)));cards.append(headers);
 const endpoint=(label,name,date,leg)=>{const row=el('div',null,{class:'np-list-grid np-endpoint'}),drive=el('span',null,{class:'np-drive-cell'}),panel=el('div',null,{class:'np-inline-leg-fix',hidden:''});const index=resolvedStops().length,accepted=leg&&(model.ignoredDriveLegs||[]).includes(driveExceptionKey(model.basics,resolvedStops(),index));drive.textContent=label==='Start'?'—':'Unavailable';if(leg){const mi=leg.distance/1609.344,hr=leg.duration/3600,reasons=[];drive.replaceChildren(el('strong',Math.round(mi)+' mi'),el('small',Number.isFinite(hr)?hr.toFixed(1)+' hr':'Time unavailable',{class:'np-muted'}));if(!model.basics.hours&&model.basics.distance&&mi>model.basics.distance)reasons.push('over '+model.basics.distance+' mi');if(model.basics.hours&&hr>model.basics.hours)reasons.push('over '+model.basics.hours+' hr');if(reasons.length&&!accepted){row.classList.add('np-list-stop-overlimit');drive.classList.add('np-over-limit');drive.append(el('small','⚠ '+reasons.join(' · '),{class:'np-limit-badge'}));}}row.append(el('strong',label+' · '+name),el('span',''),el('span',date),el('span','—'),el('span','—'),drive,el('span',''));cards.append(row,panel);if(leg)appendLegAction(drive,leg,index,panel);};
 endpoint('Start',model.basics.start.name,tripDate(0),null);
 let offset=0,resolvedIndex=0;
 for(let i=0;i<model.stops.length;i++){
  const s=model.stops[i],c=s.campground,article=el('article',null,{class:'np-list-stop'}),row=el('div',null,{class:'np-list-grid'}),detail=el('div',null,{class:'np-stop-detail'}),name=stopName(s);
  detail.hidden=!expandedStops.has(s);const toggle=btn((detail.hidden?'▸ ':'▾ ')+(i+1)+'. '+name,()=>{detail.hidden=!detail.hidden;detail.hidden?expandedStops.delete(s):expandedStops.add(s);toggle.textContent=(detail.hidden?'▸ ':'▾ ')+(i+1)+'. '+name;toggle.setAttribute('aria-expanded',String(!detail.hidden));if(!detail.hidden)detail.dispatchEvent(new Event('npt-load-local-distances'));});toggle.className='np-stop-toggle';toggle.setAttribute('aria-expanded',String(!detail.hidden));
  if(s.draft){article.classList.add('np-draft-stop');const order=el('div',null,{class:'np-order'});for(const [delta,label] of [[-1,'Move up'],[1,'Move down']]){const arrow=btn(delta<0?'↑':'↓',()=>run(()=>moveStop(s,i+delta)));arrow.setAttribute('aria-label',label+' empty stop');arrow.dataset.boundary=String(i+delta<0||i+delta>=model.stops.length);order.append(arrow);}dragStop(s,article,order);order.append(quickDeleteStop(s));row.append(el('span','—',{class:'np-list-park np-list-park-empty'}),toggle,el('span','Choose a place'),el('span','—'),el('span','—'),el('span','Pending'),order);article.append(row,detail);cards.append(article);draftEditor(s,detail);if(focusStop===s)article.dataset.focusStop='true';continue;}
  const dates=el('span',tripDate(offset)+' – '+tripDate(offset+s.nights),{class:'np-list-dates'});offset+=s.nights;
  const n=input('number',s.nights,{min:s.attractionOnly||s.kind==='attraction'?0:1,max:119,'aria-label':'Nights at '+name});n.onchange=()=>run(async()=>{const v=Number(n.value);if(!Number.isInteger(v)||v<(s.attractionOnly||s.kind==='attraction'?0:1)||t.length-s.nights+v>120){n.value=s.nights;throw Error('Enter whole nights (attractions may be 0) and keep the trip within 120 days.');}s.nights=v;s.manualNights=true;dirty=true;await render();});
  const cost=el('span',costLabel(s),{class:'np-list-cost'}),legIndex=resolvedIndex++,leg=model.route?.legs?.[legIndex],drive=el('span',null,{class:'np-drive-cell'}),legPanel=el('div',null,{class:'np-inline-leg-fix',hidden:''}),accepted=leg&&(model.ignoredDriveLegs||[]).includes(driveExceptionKey(model.basics,resolvedStops(),legIndex));if(leg){const miles=leg.distance/1609.344,hours=leg.duration/3600,reasons=[];drive.append(el('strong',Math.round(miles)+' mi'));drive.append(el('small',hours.toFixed(1)+' hr',{class:'np-muted'}));drive.title=hours.toFixed(1)+' driving hours';if(!model.basics.hours&&model.basics.distance&&miles>model.basics.distance)reasons.push('over '+model.basics.distance+' mi');if(model.basics.hours&&hours>model.basics.hours)reasons.push('over '+model.basics.hours+' hr');if(reasons.length&&!accepted){drive.classList.add('np-over-limit');drive.append(el('small','⚠ '+reasons.join(' · '),{class:'np-limit-badge'}));article.classList.add('np-list-stop-overlimit');}}else drive.textContent=model.routePending?'Pending':'Unavailable';if(leg)appendLegAction(drive,leg,legIndex,legPanel);
  const order=el('div',null,{class:'np-order'});
  for(const [delta,symbol,label] of [[-1,'↑','Move up'],[1,'↓','Move down']]){const arrow=btn(symbol,()=>run(async()=>{const j=i+delta;if(j<0||j>=model.stops.length)return;await moveStop(s,j);}));arrow.setAttribute('aria-label',label+' '+name);arrow.disabled=i+delta<0||i+delta>=model.stops.length;arrow.dataset.boundary=String(arrow.disabled);order.append(arrow);}
  dragStop(s,article,order);order.append(quickDeleteStop(s));if(focusStop===s)article.dataset.focusStop='true';
  const nights=el('div',null,{class:'np-list-nights'});
  const minNights=s.attractionOnly||s.kind==='attraction'?0:1;
  const adjust=delta=>run(async()=>{const v=s.nights+delta;if(v<minNights||t.length+delta>120)return;s.nights=v;s.manualNights=true;dirty=true;await render();});
  const down=btn('−',()=>adjust(-1)),up=btn('+',()=>adjust(1));down.setAttribute('aria-label','Decrease nights at '+name);up.setAttribute('aria-label','Increase nights at '+name);down.dataset.boundary=String(s.nights<=minNights);up.dataset.boundary=String(t.length>=120);nights.append(down,n,up);
  const parkNames=[C.parkName(s.park)||s.activities.find(a=>a.npt_parks?.name)?.npt_parks.name,...(s.groupedParks||[]).map(p=>p.name)].filter(Boolean);const park=parkNames.join(' / ')||(s.attractionOnly||s.kind==='attraction'?'Sightseeing stop':s.addressOnly?'Destination stop':'Travel stop');
  const accommodation=accommodationIssue(s,model.basics.vehicle);if(accommodation){article.classList.add('np-list-stop-overlimit');toggle.textContent=(detail.hidden?'▸ ':'▾ ')+(i+1)+'. '+(!c?'Campground required':name);}
  const parkCell=el('span',park||'—',{class:'np-list-park'+(park?'':' np-list-park-empty')});if(accommodation||s.roadDistancePending){article.classList.add('np-list-stop-overlimit');const fix=btn('Review campground',()=>run(async()=>{detail.hidden=false;expandedStops.add(s);toggle.setAttribute('aria-expanded','true');toggle.textContent='▾ '+(i+1)+'. '+name;await campSearch(s,detail);}));fix.classList.add('np-resolve-accommodation');parkCell.append(fix);}row.append(parkCell,toggle,dates,nights,cost,drive,order);article.append(row);
  article.append(legPanel,detail);cards.append(article);
  const detailGrid=el('div',null,{class:'np-stop-detail-grid'});
  const stay=el('section',null,{class:'np-stop-stay'}),plans=el('section',null,{class:'np-stop-plans'});
  const stayDisclosure=el('details',null,{class:'np-stop-disclosure'}),manage=el('details',null,{class:'np-stop-disclosure'}),other=el('details',null,{class:'np-stop-disclosure'});
  stayDisclosure.append(el('summary','Campground details & reservations'),stay);manage.append(el('summary','Manage this stop'));other.append(el('summary','Other recommended attractions'));
  detailGrid.append(plans,other,stayDisclosure,manage);detail.append(detailGrid);if(accommodation)plans.append(el('p',accommodation,{class:'np-warning'}));
  const placeActions=el('div',null,{class:'np-stop-place-actions'});
  placeActions.append(btn('Show on map',()=>{
   if(!map)return;
   if(getComputedStyle(mapCol).position!=='sticky')mapBox.scrollIntoView({block:'nearest'});
   map.flyTo(stopPoint(s),10,{duration:.5});
  }),btn('Find nearby campgrounds',()=>run(()=>campSearch(s,detail))));
  stay.append(placeActions);
  if(leg)stay.append(el('p',Math.round(leg.distance/1609.344)+' road miles · '+(leg.duration/3600).toFixed(1)+' driving hours (without breaks)'));
  if(c){
   stay.append(el('p',[c.legacyHookups,campgroundFacts(c,model.basics.vehicle)].filter(Boolean).join(' · ')));
   const official=safeURL(c.official_url),booking=safeURL(c.reservation_url),links=el('div',null,{class:'np-inline'});
   if(official)links.append(link('Campground website',official));
   if(booking&&booking!==official)links.append(link('Booking information',booking));
   if(!official&&!booking)links.append(link('View campground on Google Maps',mapPlaceUrl(c)));
   stay.append(links);
   if(c.metadata?.amenities?.length)stay.append(el('p','Listed amenities: '+c.metadata.amenities.join(' · ')));
   if(c.metadata?.maxstay)stay.append(el('p','Maximum stay listed: '+c.metadata.maxstay));
   if(c.metadata?.opening_hours)stay.append(el('p','Hours: '+c.metadata.opening_hours));
   if(c.reservation_notes)stay.append(el('p',c.reservation_notes));
   if(c.metadata?.stay_restrictions)stay.append(el('p',c.metadata.stay_restrictions,{class:'np-warning'}));
  }else if(s.nights>0&&!s.addressOnly)stay.append(el('p','No campground selected.'));
  const price=input('number',s.nightlyCost??'',{min:0,step:.01,'aria-label':'Estimated nightly cost at '+name}),currency=select([['USD','USD'],['CAD','CAD']],s.costCurrency||'USD');currency.setAttribute('aria-label','Cost currency at '+name);
  const updateCost=()=>{if(price.value!==''&&(!Number.isFinite(Number(price.value))||Number(price.value)<0)){say('Enter a nonnegative nightly cost.');return;}s.nightlyCost=price.value===''?null:Number(price.value);s.costCurrency=currency.value;dirty=true;cost.textContent=costLabel(s);};price.onchange=updateCost;currency.onchange=updateCost;
  const prices=el('div',null,{class:'np-inline'});prices.append(field('Estimated cost per night',price),field('Currency',currency));stay.append(prices);
  const acts=el('table',null,{class:'np-daily-activities'}),head=el('thead'),heading=el('tr'),tbody=el('tbody');
  for(const label of ['Day','Planned activity','Drive from campground','Est. duration',''])heading.append(el('th',label,{scope:'col'}));head.append(heading);acts.append(head,tbody);
  const firstDay=offset-s.nights,rows=dailyActivityRows(s,model.basics.pace),localDistances=[];
  if(s.nights>0&&!s.addressOnly&&c&&!accommodation){const arrival=el('tr');arrival.append(el('td',tripDate(firstDay)),el('td','Arrive & set up campsite'),el('td','—'),el('td','—'),el('td',''));tbody.append(arrival);}
  for(const {a,day,mins,estimated,overload} of rows){
   const item=el('tr'),dayCell=el('td',tripDate(firstDay+day)),activity=el('td'),duration=el('td',(estimated?'~':'')+(mins>=60?Number((mins/60).toFixed(1))+' hr':mins+' min')),action=el('td');
   activity.append(el('span',a.name));if(a.official_url&&safeURL(a.official_url))activity.append(link('Details',a.official_url));
   action.append(btn('Remove',()=>run(async()=>{dismissPlace(a.name);s.activities=s.activities.filter(x=>x!==a);dirty=true;focusStop=s;await render();})));const distance=el('td',s.campground?'—':'No campground',{class:'np-local-distance'});if(s.campground)localDistances.push({a,cell:distance});item.append(dayCell,activity,distance,duration,action);tbody.append(item);
  }
  for(let day=0;day<s.nights;day++)if(!rows.some(r=>r.day===day)&&day!==0){const item=el('tr');item.append(el('td',tripDate(firstDay+day)),el('td','Open / leisure time'),el('td','—'),el('td','—'),el('td',''));tbody.append(item);}
  plans.append(el('h4','Daily activity plan'),acts);const loadLocal=()=>{if(s.campground)activityRoadDistance(C.point(s.campground),localDistances);};detail.addEventListener('npt-load-local-distances',loadLocal);if(!detail.hidden)loadLocal();
  if(!rows.length)plans.append(el('p',s.transit?'Travel stop — overnight break to meet driving limits; sightseeing is optional.':'No individual sightseeing activities selected. Catalog coverage may be incomplete.',{class:'np-muted'}));if(s.nights>recommendedStay(s,model.basics.pace))plans.append(el('p','Stay review: '+s.nights+' nights planned; '+recommendedStay(s,model.basics.pace)+' supported by current activities. Find more activities or select Incorporate changes to review shortening this stay.',{class:'np-warning'}));
  if(rows.some(r=>r.overload))plans.append(el('p','Some days may be busy. Review activity durations or increase the stay.',{class:'np-muted'}));
  plans.append(el('small','Suggested day assignments · Drive distances are one-way by road · ~ indicates estimated visit duration',{class:'np-muted'}));
  const suggestions=el('div',null,{class:'np-attractions'}),sameActivity=(a,b)=>a.id&&b.id?a.id===b.id:a.name.toLowerCase()===b.name.toLowerCase();
  const paintSuggestions=()=>{suggestions.replaceChildren();const others=(s.options||[]).filter(a=>!s.activities.some(b=>sameActivity(a,b))).sort((a,b)=>sightPriority(a)-sightPriority(b));for(const a of others.slice(0,15)){const item=el('div',null,{class:'np-attraction'});item.append(el('strong',a.name));if(sightPriority(a)<=2)item.append(el('small','Must-see / highlight',{class:'np-muted'}));if(a.official_url)item.append(link('Details',a.official_url));item.append(btn('+ Add',()=>run(async()=>{s.activities.push(a);model.dismissedPlaces=(model.dismissedPlaces||[]).filter(x=>x!==a.name.toLowerCase());dirty=true;focusStop=s;await render();})));suggestions.append(item);}if(!others.length)suggestions.append(el('p','No additional catalog suggestions loaded.',{class:'np-muted'}));};paintSuggestions();
  other.append(suggestions,btn('Find more nearby activities',()=>run(async()=>{const jobs=await Promise.allSettled([parkSights(s.park,C.point(s.park)),attractionCandidates(stopPoint(s),30)]);if(jobs.every(x=>x.status==='rejected'))throw Error('Activity search unavailable. Try again.');for(const a of jobs.flatMap(x=>x.status==='fulfilled'?x.value:[])){if(!(s.options||[]).some(b=>sameActivity(a,b)))(s.options??=[]).push(a);}paintSuggestions();})),btn('Manage selected activities',()=>activityEditor(s,plans)));
  const notes=el('textarea',null,{'aria-label':'Notes for '+name,placeholder:'Stop notes'});notes.value=s.notes||'';notes.oninput=()=>{s.notes=notes.value;dirty=true;};manage.append(field('Stop notes',notes));
  manage.append(btn('Remove stop',()=>run(()=>removeItineraryStop(s))));
 }
 endpoint(C.miles(model.basics.start.point,model.basics.end.point)<.01?'Return':'End',model.basics.end.name,tripDate(offset),model.route?.legs?.at(-1));
 try{const L=await leaflet();if(!mapBox.isConnected)return;map=L.map(mapBox,{scrollWheelZoom:false});L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap contributors',maxZoom:19}).addTo(map);layer=L.layerGroup().addTo(map);drawMap(mapInfo);}catch(e){mapBox.textContent=e.message;}
 root.scrollTop=scroll;root.querySelectorAll('[data-boundary="true"]').forEach(b=>b.disabled=true);if(focusStop){const target=root.querySelector('[data-focus-stop]');target?.scrollIntoView({block:"nearest"});target?.querySelector("button")?.focus();focusStop=null;}
}
async function photo(id,host){if(!id||id.startsWith('saved-'))return;try{const rows=await query(db().from('npt_catalog_photos').select('url,alt_text,credit,source_url').eq('attraction_id',id).order('sort_order').limit(1));const p=rows[0];if(!p||!host.isConnected||!safeURL(p.url))return;const im=el('img',null,{src:p.url,alt:p.alt_text||'Attraction photo',class:'np-photo',loading:'lazy'});im.onerror=()=>im.remove();host.prepend(im);if(p.credit)host.append(el('small',p.credit,{class:'np-muted'}));}catch{}}
function drawMap(info){if(!map)return;const L=window.L;layer.clearLayers();const points=[model.basics.start.point,...resolvedStops().map(stopPoint),model.basics.end.point];const line=geometry||model.route?.geometry;
 if(line)L.polyline(line,{color:'#315e42',weight:4}).addTo(layer);info.textContent=line?'Calculated roads · empty rows are not mapped until you choose a place. Verify RV clearances and seasonal access.':'Road route unavailable. Only stop markers are shown; retry Recalculate trip.';
 const loop=C.miles(points[0],points.at(-1))<.01;
 points.forEach((p,i)=>{if(loop&&i===points.length-1)return;const endpoint=i===0||i===points.length-1,name=i===0?(loop?'Start / Return: ':'Start: ')+model.basics.start.name:i===points.length-1?'End: '+model.basics.end.name:'Stop '+(model.stops.indexOf(resolvedStops()[i-1])+1)+': '+stopName(resolvedStops()[i-1]);const badge=el('span',i===0?(loop?'S / R':'Start'):i===points.length-1?'End':String(model.stops.indexOf(resolvedStops()[i-1])+1),{class:'np-pin'+(endpoint?' np-endpoint-pin':'')});L.marker(p,{title:name,zIndexOffset:endpoint?500:0,icon:L.divIcon({html:badge,iconSize:endpoint?[60,29]:[29,29],iconAnchor:endpoint?[30,14]:[14,14]})}).addTo(layer).bindTooltip(name,{permanent:endpoint,direction:'top'}).bindPopup(el('strong',name));});
 for(const s of model.stops)for(const a of s.activities){if(a.latitude==null||a.longitude==null)continue;const content=el('div');content.append(el('strong',a.name),el('p',(a.description||'').slice(0,170)),link('Official details',a.official_url));const marker=L.marker(C.point(a),{icon:L.divIcon({html:el('span','◆',{class:'np-pin attraction'}),iconSize:[24,24]})}).addTo(layer).bindTooltip(a.name).bindPopup(content);marker.on('popupopen',()=>photo(a.id,content));}
 map.fitBounds(L.latLngBounds(line||points),{padding:[30,30],maxZoom:11});
}
async function calculateRoute(basics,stops){
 const pts=[basics.start.point,...stops.map(stopPoint),basics.end.point];
 const suffix='/route/v1/driving/'+pts.map(p=>p[1]+','+p[0]).join(';')+'?overview=simplified&geometries=geojson&steps=true';
 let data;try{data=await json('https://routing.openstreetmap.de/routed-car'+suffix);if(data.code!=='Ok'||!data.routes?.[0])throw Error('No road route');}catch{data=await json('https://router.project-osrm.org'+suffix);}if(data.code!=='Ok'||!data.routes?.[0]||data.routes[0].legs.length!==pts.length-1)throw Error('No road route found. Try replacing a stop or campground.');
 const r=data.routes[0];
 return {legGeometry:r.legs.map(l=>l.steps.flatMap(s=>s.geometry.coordinates.map(p=>[p[1],p[0]]))),legs:r.legs.map(l=>({distance:l.distance,duration:l.duration})),geometry:r.geometry.coordinates.map(p=>[p[1],p[0]]),calculatedAt:new Date().toISOString()};
}
async function route(redraw=true){
 const routeModel=model,routeOp=op;
 say('Calculating the driving route…');
 const next=await calculateRoute(model.basics,resolvedStops());
 if(!root||model!==routeModel||op!==routeOp)return;
 model.route=next;model.routePending=false;geometry=next.geometry;dirty=true;
 if(redraw){await render();say('Road route calculated. Highlighted legs exceed your driving preferences.');}
}

function activityEditor(s,card){card.querySelector('.np-activity-editor')?.remove();const box=el('div',null,{class:'np-search np-activity-editor'});box.append(el('h4','Attractions at this stop'));for(const a of s.options||[]){const check=input('checkbox');check.checked=s.activities.some(x=>x.id===a.id);const label=el('label',null,{class:'np-check'});label.append(check,' '+a.name);box.append(label);check.onchange=()=>{s.activities=check.checked?[...s.activities,a]:s.activities.filter(x=>x.id!==a.id);dirty=true;};}box.append(btn('Done',()=>run(render)));card.append(box);box.scrollIntoView({block:'nearest'});}
async function campSearch(s,card){
 card.querySelector('.np-camp-search')?.remove();
 const box=el('div',null,{class:'np-search np-camp-search'});
 const form=el('form',null,{class:'np-inline'});
 const q=input('search','',{placeholder:'Search by campground name or brand','aria-label':'Campground name or brand'});
 const radius=select([['15','Within 15 miles'],['30','Within 30 miles'],['50','Within 50 miles'],['100','Within 100 miles']],'30');
 radius.setAttribute('aria-label','Campground search distance');
 form.append(q,radius,el('button','Search',{class:'btn primary',type:'submit'}));
 const full=input('checkbox'),unknown=input('checkbox');
 unknown.checked=true;
 const results=el('div'),msg=el('p','Searching nearby…',{role:'status'});
 box.append(el('h4','Campgrounds near '+s.park.name),form);
 for(const [control,label] of [[full,'Full hookups only'],[unknown,'Include sites with unconfirmed equipment fit']]){
  const row=el('label',null,{class:'np-check'});
  row.append(control,' '+label);box.append(row);
 }
 box.append(msg,results,link('Map data © OpenStreetMap contributors','https://www.openstreetmap.org/copyright'));
 card.append(box);
 let found=[],coverage='';
 const names=camp=>[camp.name,...(Array.isArray(camp.metadata?.aliases)?camp.metadata.aliases:[])];
 const nameKey=name=>attractionWords(name).join('');
 const matches=(camp,words)=>{
  const name=nameKey([...names(camp),camp.operator,camp.metadata?.brand].filter(Boolean).join(' '));
  return words.every(word=>name.includes(word));
 };
 function show(){
  results.replaceChildren();
  const words=attractionWords(q.value);
  const filtered=found.filter(c=>{
   const fit=C.fit(c,model.basics.vehicle);
   return validOvernightBreak(c,model.basics.vehicle)&&(unknown.checked||!fit.unknown)&&
    (!full.checked||c.electric_hookups&&c.water_hookups&&c.sewer_hookups)&&matches(c,words);
  });
  msg.textContent=(filtered.length?filtered.length+' nearby options · '+(found.length-filtered.length)+' hidden by filters. ':
   'No matches with these filters. Try a shorter name or a wider radius. ')+coverage+
   ' Distances are by road when available. Map listings do not confirm RV fit or availability.';
  for(const c of filtered){
   const row=el('div',null,{class:'np-result'});
   row.append(el('h4',c.name),
    el('p',(c.road_miles==null?'Road distance unavailable':c.road_miles.toFixed(1)+' road miles')+' · '+C.hookups(c)),
    el('p',campgroundFacts(c,model.basics.vehicle)),
    link(c.official_url||c.reservation_url?'Official information':'Map listing',placeDetailsUrl(c)),
    btn('Use this campground',()=>run(async()=>{
     s.campground=c;s.roadDistancePending=!(s.park?.id&&c.park_id===s.park.id&&c.metadata?.park_relationship==='inside')&&(c.road_miles==null||c.road_miles>30);s.nightlyCost=null;changed();await render();say('Campground replaced. Select Incorporate changes when you finish editing.');
    })));
   if(c.metadata?.amenities?.length)row.append(el('p','Listed amenities: '+c.metadata.amenities.join(' · ')));
   if(c.metadata?.opening_hours)row.append(el('p','Hours: '+c.metadata.opening_hours));
   if(c.phone)row.append(el('p','Phone: '+c.phone));
   if(c.reservation_notes)row.append(el('p',c.reservation_notes));
   results.append(row);
  }
 }
 async function search(){
  const term=q.value.trim(),words=attractionWords(term),center=stopPoint(s),range=Number(radius.value);
  msg.textContent=words.length?'Searching for '+term+'…':'Searching catalog and mapped campgrounds…';
  results.replaceChildren();
  let catalog;
  if(words.length){
   const latRange=range/68,lonRange=latRange/Math.max(.01,Math.cos(center[0]*Math.PI/180));
   let request=db().from('npt_campgrounds').select('*')
    .gte('latitude',center[0]-latRange).lte('latitude',center[0]+latRange).not('longitude','is',null);
   if(center[1]-lonRange>=-180&&center[1]+lonRange<=180){
    request=request.gte('longitude',center[1]-lonRange).lte('longitude',center[1]+lonRange);
   }
   for(const word of words){
    request=request.or(['name','operator','metadata->>brand','metadata->>aliases'].map(field=>field+'.ilike.%'+word+'%').join(','));
   }
   catalog=query(request.limit(100).abortSignal(AbortSignal.timeout(15000)));
  }else catalog=campsNear(center,range);
  const sources=await Promise.allSettled([
   catalog,words.length?searchMappedCampgrounds(term,center,range):mappedCampgrounds(center,range)
  ]);
  found=[];
  for(const source of sources){
   if(source.status!=='fulfilled')continue;
   for(const camp of source.value){
    if(C.miles(center,C.point(camp))>range||!matches(camp,words))continue;
    const keys=names(camp).map(nameKey).filter(Boolean);
    if(!found.some(other=>C.miles(C.point(other),C.point(camp))<.5&&names(other).map(nameKey).some(key=>keys.includes(key)))){
     found.push({...camp});
    }
   }
  }
  coverage=sources.every(x=>x.status==='fulfilled')?'Searched the catalog and OpenStreetMap.':
   sources.every(x=>x.status==='rejected')?'Both search services are unavailable. Please retry.':
   sources[1].status==='rejected'?'Map search unavailable. Showing catalog matches.':'Catalog unavailable. Showing mapped matches.';
  if(found.length)msg.textContent='Found '+found.length+' listings. Calculating road distances…';
  for(let offset=0;offset<found.length;offset+=40){
   const batch=found.slice(offset,offset+40),pts=[center,...batch.map(C.point)];
   try{
    const table=await json('https://routing.openstreetmap.de/routed-car/table/v1/driving/'+pts.map(p=>p[1]+','+p[0]).join(';')+'?sources=0&annotations=distance');
    batch.forEach((camp,i)=>{
     const meters=table.distances?.[0]?.[i+1];
     camp.road_miles=meters==null?null:meters/1609.344;
    });
   }catch{batch.forEach(camp=>camp.road_miles=null);}
  }
  found=found.filter(c=>c.road_miles==null||c.road_miles<=range)
   .sort((a,b)=>(a.road_miles??Infinity)-(b.road_miles??Infinity));
  show();
 }
 form.onsubmit=event=>{event.preventDefault();run(search);};
 radius.onchange=()=>run(search);
 q.oninput=show;full.onchange=show;unknown.onchange=show;
 await search();
 box.scrollIntoView({block:'nearest'});
}
function parkSearch(host){host.querySelector('.np-park-search')?.remove();const box=el('div',null,{class:'np-search np-park-search'}),q=input('search','',{placeholder:'Search national or state parks','aria-label':'Park name'}),results=el('div');box.append(q,btn('Find park stop',()=>run(async()=>{if(q.value.trim().length<2)throw Error('Enter at least two letters.');const rows=await query(db().from('npt_parks').select('id,name,region,latitude,longitude,designation,official_url').in('designation',['national_park','national_park_canada','state_park']).ilike('name','%'+q.value.trim()+'%').not('latitude','is',null).limit(20));results.replaceChildren();for(const p of rows.filter(p=>!model.stops.some(s=>s.park.id===p.id)))results.append(btn(`${p.name} · ${p.region||''}`,()=>run(async()=>{if(C.buildTrip(model).length>118||model.stops.length>=100)throw Error('Limit reached: 120 days or 100 stops.');model.stops.push(await createStop(p));changed();await render();})));if(!results.children.length)results.textContent='No new matching parks with map coordinates.';})),results);const location=locationField('Or add a city / overnight stop');box.append(location.box,btn('Add this location',()=>run(async()=>{const loc=location.get();if(!loc)throw Error('Find and select a location first.');if(C.buildTrip(model).length>118)throw Error('Limit reached: 120 days.');model.stops.push(await createStop({id:null,name:loc.name,latitude:loc.point[0],longitude:loc.point[1]}));changed();await render();})));host.append(box);q.focus();}
function draftSaveIssues(m,stops){
 const issues=[],days=1+stops.reduce((n,s)=>n+Number(s.nights||0),0);
 if(days!==m.basics.days)issues.push('Requested '+m.basics.days+' days; planned '+days+' days');
 if(m.durationReplan)issues.push('Revised duration needs review');
 if(m.routePending||!m.route)issues.push('Driving route needs review');
 for(const s of stops){if(s.roadDistancePending)issues.push(s.park.name+': campground road distance needs verification');const issue=accommodationIssue(s,m.basics.vehicle);if(issue)issues.push((s.park?.name||'Stop')+': '+issue);}
 for(const p of missingDestinations(m.basics,stops))issues.push('Required destination missing: '+p.name);
 const legs=m.route?.legs||[];const unresolved=legs.filter((l,i)=>exceedsDriveLimits(l.distance,l.duration,m.basics)&&!(m.ignoredDriveLegs||[]).includes(driveExceptionKey(m.basics,stops,i))).length;
 if(unresolved)issues.push(unresolved+' driving leg(s) exceed preferences');
 return issues;
}
async function save(){
 if(model.stops.some(s=>s.draft))throw Error('Choose a place for each empty row, or remove it, before saving.');
 if(!model.stops.length)throw Error('Add at least one stop.');
 const issues=draftSaveIssues(model,resolvedStops());
 if(issues.length){
  if(editing&&editing.privacy&&editing.privacy!=='private')throw Error('Make this trip private before saving an incomplete draft. Outstanding: '+issues.join('; '));
  if(!window.confirm('Save your current itinerary as a private draft?\n\n'+issues.join('\n')+'\n\nYou can resolve these issues later. Unaccepted replacement proposals are not saved.'))return;
 }
 if(!editing){const suggested=requiredRegions(model.basics).map(s=>s.name).join(' & ');const name=window.prompt('Name your new trip',model.basics.name||(suggested?suggested+' – '+model.basics.days+'-Day Tour':''));if(name===null)return;if(!name.trim())throw Error('Enter a trip name.');model.basics.name=name.trim();}
 if(!model.basics.name?.trim())throw Error('Enter a trip name under Trip parameters before saving.');
 model.draftStatus=issues.length?'incomplete':'reviewed';model.draftIssues=issues;
 const trip=C.buildTrip(model);if(trip.length>120)throw Error('Limit this itinerary to 120 days.');
 say('Saving '+(issues.length?'private draft':'trip')+' to your account…');const id=await window.nptCloud.saveProposal(trip,editing);dirty=false;close(true);window.openTrip(id);
}
// The existing campground tab uses the same nearby catalog search for generated trips.
window.editNptProposal=trip=>window.openNptPlanner(trip);
})();


