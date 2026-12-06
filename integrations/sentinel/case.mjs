export const caseId = 'SYN-104';
export const workspace = 'sentinel-demo';
export const records = Object.freeze([
  {id:'ID-01', source:'Synthetic identity alert', at:'2026-12-06T08:00:02Z', text:'Two sign-ins to the same demo account were attributed to different regions within two minutes.'},
  {id:'ID-02', source:'Synthetic sign-in log', at:'2026-12-06T08:00:07Z', text:'Both sign-ins succeeded. The second session carried a managed-device tag; the alert lacked the device identifier.'},
  {id:'EP-01', source:'Synthetic endpoint inventory', at:'2026-12-06T08:01:00Z', text:'Both session IDs map to the same enrolled device. This weakens the initial account-compromise hypothesis.'},
  {id:'CH-01', source:'Synthetic change record', at:'2026-12-06T07:55:00Z', text:'A scheduled VPN egress change covered the alert window and matches the second region. This explains the observed location change; it does not prove who used the account.'},
]);
export const ticketAction = Object.freeze({workspace, caseId, operation:'create_sandbox_ticket', target:'demo-review-queue', title:'Review identity alert SYN-104', severity:'low'});
export function assessment(evidence) {
  const count=evidence.length;
  const next=['identity','endpoint','change',null][count-1];
  return {caseId, workspace, evidence:[...evidence].sort((a,b)=>a.at.localeCompare(b.at)), next,
    observations: count < 3 ? ['The two locations are reported by the synthetic identity records.'] : ['Both sessions map to the same managed device.'],
    openHypothesis: count<3?'Possible account misuse; device evidence is incomplete.':count===3?'Account misuse remains unproven. Check the change record for a benign explanation.':'The VPN change fits the observations. Account misuse was not established.',
    severity: count===4?'low':'undetermined',
    replan:count>=3?'The same-device evidence conflicts with the initial interpretation, so check the VPN change record instead of treating the alert as confirmed compromise.':null};
}
