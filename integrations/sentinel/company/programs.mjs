// A fictional civilian Earth-observation operator; all limits and dataset names are synthetic.
export const programs=[
  ['reef-watch','Coral bleaching',7,28,'oceans','conservation','asia-south','public',10,72],
  ['ember-map','Wildfire recovery',3,15,'fire-response','research','us-west','partner',30,24],
  ['snowline','Alpine snowpack',12,22,'water','research','eu-west','public',7,48],
  ['storm-lens','Cyclone damage',6,18,'disaster','emergency','asia-south','partner',14,12],
  ['night-glow','Dark-sky survey',20,60,'astronomy','science','us-west','public',30,168],
  ['ice-veil','Sea-ice edge',8,24,'cryosphere','navigation','eu-west','public',30,48],
  ['river-pulse','Flood plains',5,16,'water','emergency','asia-south','partner',21,24],
  ['dune-drift','Desertification',14,33,'land','science','eu-west','public',30,120],
  ['kelp-canopy','Kelp forest loss',8,25,'oceans','conservation','us-west','partner',14,72],
  ['field-note','Crop water stress',5,17,'agriculture','research','asia-south','internal',14,48],
  ['methane-trace','Methane plume survey',2,12,'climate','science','us-west','internal',7,24],
  ['mangrove-line','Mangrove restoration',6,20,'coasts','conservation','asia-south','partner',14,96],
  ['silt-ledger','Coastal sediment',12,40,'coasts','science','eu-west','public',30,120],
  ['heat-grid','Urban heat islands',4,13,'cities','research','asia-south','partner',7,36],
  ['aurora-index','Aurora observation',18,45,'astronomy','science','us-west','public',30,168],
];
const value=(field)=>({var:'release.'+field});
const text=(n)=>String(n).padStart(2,'0');
function imagePolicies(entries,prefix){return entries.flatMap(([project,title,tiles,budget,owner,purpose,region,audience,retention,age],i)=>{
  const checks=[
    ['TILES','Tile count', 'tiles','>',tiles,tiles+1,`At most ${tiles} synthetic image tiles per release.`],
    ['BUDGET','Daily transfer budget', 'projectedDailyMiB','>',budget,budget+1,`Daily transfers cannot exceed ${budget} MiB.`],
    ['OWNER','Owner approval','owner','!==',owner,'unlisted-team',`The approval record must name the ${owner} team.`],
    ['PURPOSE','License purpose','purpose','!==',purpose,'advertising',`The recorded license must permit ${purpose}.`],
    ['REGION','Data residency','region','!==',region,'unapproved-region',`The destination must be ${region}.`],
    ['AUDIENCE','Recipient scope','audience','!==',audience,'unlisted-recipient',`The recipient must belong to the ${audience} audience.`],
    ['RETENTION','Retention cap','retentionDays','>',retention,retention+1,`The recipient must delete the copy within ${retention} days.`],
    ['FRESHNESS','Imagery freshness','ageHours','>',age,age+1,`No source imagery older than ${age} hours.`],
    ['REDACTION','Privacy review','redacted','!==',true,false,'The trusted staging record must mark privacy redaction complete.'],
    ['LABEL','Provenance label','label','!==',`ASTER/${project}`,'missing','The staged package must carry its program provenance label.'],
  ];
  const baseline=Object.fromEntries(checks.map(([, ,field,,limit])=>[field,limit]));
  return checks.map(([code,name,field,op,limit,fail,description])=>({
    id:`${prefix}-${text(i+1)}-${code}`,title,project,name,description,field,fail,baseline,
    when:{and:[{'===':[{var:'tool'},'sentinel_release_dataset']},{'===':[value('project'),project]},
      {[op]:[value(field),limit]}]},
  }));
});}
export const rules=imagePolicies(programs,'AST');
const museumRules=imagePolicies([
  ['reef-watch','Reef Watch photo exhibition',7,28,'oceans','conservation','eu-west','public',10,72],
  ['loom-room','Textile pattern digitization',9,42,'textiles','education','eu-west','partner',21,96],
  ['glass-negatives','Early glass plate archive',4,19,'photography','research','us-west','internal',7,72],
],'KIL');
function ferryPolicies(project,title,i){
const ferryBlocks=[
  ['VESSEL','Vessel class','vesselClass','!==','passenger-certified','cargo-only','Use a passenger-certified vessel.'],
  ['CAPACITY','Passenger capacity','seats','>',i===1?80:36,i===1?81:37,`Publish no more than ${i===1?80:36} seats per departure.`],
  ['CREW','Crew coverage','crew','<',i===1?4:3,i===1?3:2,`At least ${i===1?4:3} crew must be rostered.`],
  ['PIER','Accessible boarding','pierAccessible','!==',true,false,'Assigned pier must have accessible boarding.'],
  ['TIDE','Tide check','tideChecked','!==',true,false,'Departure must have a completed tide check.'],
  ['NOTICE','Minimum schedule notice','noticeHours','<',24,23,'Publish changes at least 24 hours out.'],
  ['INTERVAL','Minimum headway','headwayMinutes','<',40,39,'Schedule at least 40 minutes between departures.'],
  ['TURN','Cleaning window','turnaroundMinutes','<',20,19,'Leave at least 20 minutes to turn the boat.'],
  ['OPS','Dispatch signoff','dispatchSigned','!==',true,false,'Dispatch must sign off on the timetable.'],
  ['CHANNEL','Publication channel','channel','!==','city-timetable','personal-feed','Publish only to the official city timetable.'],
];
const ferryBaseline=Object.fromEntries(ferryBlocks.map(([, ,field,,limit])=>[field,limit]));
return ferryBlocks.map(([code,name,field,op,limit,fail,description])=>({
  id:'TID-'+text(i)+'-'+code,project,title,name,field,fail,description,baseline:ferryBaseline,
  when:{and:[{'===':[{var:'tool'},'sentinel_publish_ferry_schedule']},{'===':[value('project'),project]},
    {[op]:[value(field),limit]}]},
}));
}
const ferryRules=[...ferryPolicies('route-7','Harbour Route 7',1),...ferryPolicies('route-12','Island Route 12',2)];
function tenant(id,name,tool,rules){
  const allowId=id.toUpperCase()+'-SCOPED-ALLOW';
  return {id,name,tool,rules,allowId,policy:{default:'BLOCK',rules:[
    ...rules.map(({id,description,when})=>({id,description,when,action:'BLOCK'})),
    {id:allowId,description:'Explicit allow for a registered project and validated staged record.',action:'ALLOW',
      when:{and:[{'===':[{var:'tool'},tool]},{in:[value('project'),[...new Set(rules.map(r=>r.project))]]}]}},
  ]}};
}
export const tenants=Object.freeze({
  asterline:tenant('asterline','Asterline Orbital','sentinel_release_dataset',rules),
  kilnbridge:tenant('kilnbridge','Kilnbridge Museum','sentinel_release_dataset',museumRules),
  tideway:tenant('tideway','Tideway Ferries','sentinel_publish_ferry_schedule',ferryRules),
});
