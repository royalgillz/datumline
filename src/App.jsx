
import React, { useEffect, useMemo, useState, useRef, useCallback, createContext, useContext } from "react";
import { apiLogin, apiLogout, apiGetState, apiSaveState } from "./lib/api";
import { motion, AnimatePresence } from "framer-motion";
import {
  ShieldCheck, LayoutDashboard, ClipboardCheck, ListChecks, FilePlus2,
  AlertTriangle, CheckCircle2, Clock3, Repeat2, BarChart3, UserRoundCog, Users,
  Scale, Flag, History, LogIn, LogOut, Menu, X, Plus, Save, Pencil,
  Trash2, Search, ChevronRight, ChevronLeft, ChevronUp, ChevronDown, Activity, BriefcaseBusiness, Eye, ArrowLeft,
  SendHorizonal, Bell, CheckCheck, Inbox, Home, AlertCircle, Info,
  Wand2, Table2, ListFilter, Eye as EyeIcon, FileSpreadsheet, Upload,
  PanelLeftClose, PanelLeftOpen, RotateCcw, Command
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const APP_VERSION = "V1.103";
const DATA_SCHEMA_VERSION = 10.1;
const V10_1_MIGRATION_ID = "v10.1-phases-1-3";
const V10_1_FULL_MIGRATION_ID = "v10.1-phases-4-9";
const STORAGE_KEY = "carenetwork-qa-v4-app-data";

const ROLES = ["QAS", "QA Lead", "Administrator", "Operational Personnel", "Operational Lead", "Program Director"];
const PROGRAM_SCOPED_ROLES = ["QAS", "QA Lead", "Operational Personnel", "Operational Lead", "Program Director"];
const RATING_OPTIONS = ["5", "4", "3", "2", "1", "NA"];

const INK = "#181D26";
const INK_SOFT = "#333840";
const ACCENT = "#1B61C9";
const ACCENT_HOVER = "#164E9E";
const RADIUS = { card: "rounded-lg", panel: "rounded-md", control: "rounded-md", pill: "rounded-full" };
const SPACE = { cardPad: "p-4", sectionGap: "space-y-5", headerPad: "px-4 py-3" };
const WORKSPACE_BADGE = "border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-50";
const SURFACE = `border border-slate-200 bg-white ${RADIUS.card}`;
const SURFACE_FLAT = `border border-slate-200 bg-white ${RADIUS.panel}`;

const REQUIRED_ACTION_TIERS = {
  targeted_coaching: { key: "targeted_coaching", label: "Targeted Coaching", tone: "border-[#1B61C9]/30 bg-[#1B61C9]/10 text-[#1B61C9]", routingRequired: false },
  formal_retraining: { key: "formal_retraining", label: "Formal Retraining & Performance Review", tone: "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]", routingRequired: true },
  escalation_corrective: { key: "escalation_corrective", label: "Escalation to Ops Leadership for Corrective Action Plan", tone: "border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#D70015]", routingRequired: true },
  immediate_leadership: { key: "immediate_leadership", label: "Immediate Leadership Review", tone: "border-[#FF3B30]/40 bg-[#FF3B30]/15 text-[#D70015]", routingRequired: true },
};
function requiredActionFor(count, severity) {
  if (severity === "Critical" && count >= 2) return REQUIRED_ACTION_TIERS.immediate_leadership;
  if (count >= 4) return REQUIRED_ACTION_TIERS.escalation_corrective;
  if (count === 3) return REQUIRED_ACTION_TIERS.formal_retraining;
  if (count === 2) return REQUIRED_ACTION_TIERS.targeted_coaching;
  return null;
}
const RECURRENCE_CASE_STATUSES = ["Open", "Action Logged", "Routed to Leadership", "Resolved", "Adjusted Below Threshold"];
function recurrenceCaseStatusTone(status) {
  if (status === "Resolved") return "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]";
  if (status === "Routed to Leadership") return "border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6]";
  if (status === "Action Logged") return "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]";
  return "border-slate-200 bg-slate-100 text-slate-600";
}
const FLAG_SEVERITIES = [
  { key: "Critical", label: "Critical", tone: "border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#D70015]" },
  { key: "High", label: "High", tone: "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]" },
  { key: "Medium", label: "Medium", tone: "border-[#FFCC00]/40 bg-[#FFCC00]/10 text-[#8A6D00]" },
];
function flagSeverityMeta(severity) {
  return FLAG_SEVERITIES.find(s => s.key === severity) || { key: null, label: "Unassigned", tone: "border-slate-200 bg-slate-100 text-slate-500" };
}

const MIDDOT = "\u00b7";
const ENDASH = "\u2013";
const EMDASH = "\u2014";

const BUSINESS_TIMEZONES = [
  { value: "America/New_York", label: "Eastern Time (US)" },
  { value: "America/Chicago", label: "Central Time (US)" },
  { value: "America/Denver", label: "Mountain Time (US)" },
  { value: "America/Los_Angeles", label: "Pacific Time (US)" },
  { value: "Asia/Karachi", label: "Pakistan Time" },
  { value: "UTC", label: "UTC" },
];
const DEFAULT_TIMEZONE = "America/New_York";

const EFFECTIVE_SEVERITY_RANK = { Critical: 4, High: 3, Medium: 2, "Meets Standard": 1 };
function normalizeSeverityLabel(input){if(!input)return null;const key=String(input).toLowerCase();if(key==="critical")return "Critical";if(key==="high")return "High";if(key==="medium")return "Medium";if(key==="meets"||key==="meets standard")return "Meets Standard";return null;}
function computeEffectiveSeverity(evaluation){let best=normalizeSeverityLabel(evaluation.scoreClassification?.key)||"Meets Standard";[...safeArray(evaluation.redFlags),...safeArray(evaluation.criticalFlags)].forEach(f=>{const label=normalizeSeverityLabel(f.severitySnapshot);if(label&&EFFECTIVE_SEVERITY_RANK[label]>EFFECTIVE_SEVERITY_RANK[best])best=label;});if(safeArray(evaluation.criticalFlags).length>0)best="Critical";return best;}
function formatBusinessDuration(hours){if(hours===null||hours===undefined||!Number.isFinite(Number(hours)))return EMDASH;const totalMinutes=Math.round(Math.abs(Number(hours))*60);const h=Math.floor(totalMinutes/60),m=totalMinutes%60;return h===0?`${m}m`:`${h}h ${m}m`;}
function attemptConfigSnapshot(attempt,fallbackTimezone=DEFAULT_TIMEZONE){return {timezone:attempt?.timezoneSnapshot||fallbackTimezone,businessStart:attempt?.businessStartSnapshot||"09:00",businessEnd:attempt?.businessEndSnapshot||"18:00",workingDays:attempt?.workingDaysSnapshot||[1,2,3,4,5]};}
function attemptElapsedBusinessHours(attempt,now=new Date()){if(!attempt?.startedAtIso)return null;return businessHoursBetween(attempt.startedAtIso,attempt.completedAtIso||now,attemptConfigSnapshot(attempt));}
function attemptOverdueBusinessHours(attempt,now=new Date()){if(!attempt?.deadlineIso)return null;const end=attempt.completedAtIso||now;if(new Date(end)<=new Date(attempt.deadlineIso))return null;return businessHoursBetween(attempt.deadlineIso,end,attemptConfigSnapshot(attempt));}
function formatAttemptDuration(attempt,now=new Date()){const over=attemptOverdueBusinessHours(attempt,now);if(over!==null&&over>0)return `Overdue by ${formatBusinessDuration(over)}`;return formatBusinessDuration(attemptElapsedBusinessHours(attempt,now));}
function slaStatusTone(status) {
  if (status === "Overdue") return "border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#D70015]";
  if (status === "Due Soon") return "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]";
  if (status === "On Track") return "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]";
  if (status === "Unknown") return "border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6]";
  return "border-slate-200 bg-slate-100 text-slate-500";
}
function SlaBadge({ evaluation, timezone, size = "sm" }) {
  const info = getSlaInfo(evaluation, timezone);
  if (!info) return <span className="text-xs text-slate-400">{EMDASH}</span>;
  const padding = size === "lg" ? "px-2.5 py-1 text-sm" : "px-2 py-0.5 text-xs";
  const parsedDeadline = validV101Date(info.deadlineIso);
  const deadlineLabel = parsedDeadline ? parsedDeadline.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : EMDASH;
  return <span className={`inline-flex items-center gap-1.5 ${RADIUS.pill} border font-semibold ${padding} ${slaStatusTone(info.status)}`} title={info.status === "Unknown" ? `${info.stageLabel} - SLA cannot be calculated` : info.stageLabel}>
    {info.status === "Overdue" ? <AlertTriangle size={11}/> : info.status === "Due Soon" ? <Clock3 size={11}/> : info.status === "Unknown" ? <AlertCircle size={11}/> : <CheckCircle2 size={11}/>}
    {info.status} {MIDDOT} {deadlineLabel}
  </span>;
}


// === V10.1 PHASES 1-3: persistent SLA foundation, business-hour engine and workflow attempts ===
const SLA_STAGE_TYPES = Object.freeze({ QAS_SUBMISSION:"qas_submission", QAS_REWORK:"qas_rework", QA_LEAD_REVIEW:"qa_lead_review", OPS_COACHING:"ops_coaching", QA_LEAD_VERIFICATION:"qa_lead_verification" });
const SLA_OUTCOMES = Object.freeze({ PENDING:"Pending", COMPLIANT:"Compliant", NONCOMPLIANT:"Noncompliant", UNKNOWN:"Unknown", NOT_APPLICABLE:"Not Applicable" });
const DEFAULT_BREACH_CATEGORY_LABELS = ["Workload / Queue Volume","Staffing / Coverage","Reassignment Delay","Missing Information","Technical / System Issue","Encounter or Recording Access Issue","Awaiting Internal Clarification","Process Error","Other"];
const CANONICAL_SEED_SEVERITIES = { "RF-04":"Medium", "RF-07":"Medium", "CF-03":"Critical" };
const V101_DEFAULT_ALLOWANCES = { qas_submission:9, qas_rework:9, qa_lead_review:{Critical:2,High:9,Medium:18,"Meets Standard":18}, ops_coaching:9, qa_lead_verification:9 };
const safeArray = value => Array.isArray(value) ? value : [];
const makeV101Id = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
// F-01 fix: `new Date(null)` coerces to the Unix epoch rather than an invalid
// date, so an open attempt (completedAtIso === null) parsed as 1 Jan 1970 and
// made slaAttemptOutcome report every in-flight attempt as Compliant.
const validV101Date = value => { if (value === null || value === undefined || value === "") return null; const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; };
function v101ZonedParts(value, timeZone) { const d=validV101Date(value); if(!d) return null; const p=new Intl.DateTimeFormat("en-US",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",weekday:"short"}).formatToParts(d).reduce((a,x)=>({...a,[x.type]:x.value}),{}); return {year:+p.year,month:+p.month,day:+p.day,hour:+p.hour,minute:+p.minute,second:+p.second,weekday:{Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6}[p.weekday]}; }
function v101OffsetMs(date,tz){const p=v101ZonedParts(date,tz);return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-date.getTime();}
function v101LocalToUtc(p,tz){const seed=new Date(Date.UTC(p.year,p.month-1,p.day,p.hour||0,p.minute||0,p.second||0));const first=new Date(seed.getTime()-v101OffsetMs(seed,tz));return new Date(seed.getTime()-v101OffsetMs(first,tz));}
function localInputToUtc(value,timeZone){const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value||""));if(!m)return new Date(NaN);return v101LocalToUtc({year:+m[1],month:+m[2],day:+m[3],hour:+m[4],minute:+m[5],second:0},timeZone||DEFAULT_TIMEZONE);}
function v101ClockMinutes(clock){const m=/^(\d{2}):(\d{2})$/.exec(clock||"");if(!m)throw new Error(`Invalid clock ${clock}`);return +m[1]*60 + +m[2];}
function v101DayBoundary(date,config,clock){const p=v101ZonedParts(date,config.timezone);const n=v101ClockMinutes(clock);return v101LocalToUtc({...p,hour:Math.floor(n/60),minute:n%60,second:0},config.timezone);}
function v101ShiftDay(date,n,config){const p=v101ZonedParts(date,config.timezone);return v101LocalToUtc({...p,day:p.day+n,hour:12,minute:0,second:0},config.timezone);}
function v101IsWorkday(date,config){return safeArray(config.workingDays).includes(v101ZonedParts(date,config.timezone).weekday);}
function v101NextOpening(value,config){let c=validV101Date(value);for(let i=0;i<370;i++){if(!v101IsWorkday(c,config)){c=v101DayBoundary(v101ShiftDay(c,1,config),config,config.businessStart);continue;}const open=v101DayBoundary(c,config,config.businessStart), close=v101DayBoundary(c,config,config.businessEnd);if(c<open)return open;if(c>=close){c=v101DayBoundary(v101ShiftDay(c,1,config),config,config.businessStart);continue;}return c;}throw new Error("No business opening found");}
function addBusinessHours(value,hours,config){let c=v101NextOpening(value,config), left=Math.max(0,+hours||0)*3600000;while(left>0){const close=v101DayBoundary(c,config,config.businessEnd), available=Math.max(0,close-c);if(left<=available)return new Date(c.getTime()+left);left-=available;c=v101NextOpening(v101DayBoundary(v101ShiftDay(c,1,config),config,config.businessStart),config);}return c;}
function businessHoursBetween(from,to,config){let a=validV101Date(from),b=validV101Date(to);if(!a||!b)return null;const sign=b>=a?1:-1;let c=sign>0?a:b,limit=sign>0?b:a,total=0;for(let i=0;c<limit&&i<10000;i++){if(v101IsWorkday(c,config)){const open=v101DayBoundary(c,config,config.businessStart),close=v101DayBoundary(c,config,config.businessEnd),s=new Date(Math.max(c,open)),e=new Date(Math.min(limit,close));if(e>s)total+=e-s;}c=v101DayBoundary(v101ShiftDay(c,1,config),config,config.businessStart);}return sign*total/3600000;}
function makeProgramSlaConfig(program,fallback=DEFAULT_TIMEZONE){return {id:`SLA-${program.code}`,programCode:program.code,timezone:program.slaConfig?.timezone||fallback,businessStart:"09:00",businessEnd:"18:00",workingDays:[1,2,3,4,5],businessDayHours:9,allowancesBusinessHours:JSON.parse(JSON.stringify(V101_DEFAULT_ALLOWANCES)),version:1,status:"Active"};}
function getProgramSlaConfig(data,evaluation){return safeArray(data?.programSlaConfigs).find(c=>c.programCode===evaluation.programCode)||makeProgramSlaConfig({code:evaluation.programCode||"DEFAULT"},data?.settings?.timezone||DEFAULT_TIMEZONE);}
function allowanceForStage(stage,severity,config){return stage===SLA_STAGE_TYPES.QA_LEAD_REVIEW ? +(config.allowancesBusinessHours.qa_lead_review[severity]??18) : +config.allowancesBusinessHours[stage];}
function makeOwnershipEntry(owner,reason,at=new Date().toISOString()){return {id:makeV101Id("OWN"),ownerUserId:owner?.id||null,ownerName:owner?.name||owner||null,assignedAtIso:at,releasedAtIso:null,reason,alreadyOverdueAtAssignment:false};}
function makeSlaAttempt(evaluation,stage,owner,startIso,allowance,config,severity=null,reason="Stage opened"){const start=validV101Date(startIso);const deadline=start?addBusinessHours(start,allowance,config):null;return {id:makeV101Id("SLA"),evaluationId:evaluation.id,programCode:evaluation.programCode,stageType:stage,attemptNumber:safeArray(evaluation.slaAttempts).filter(a=>a.stageType===stage).length+1,startedAtIso:start?.toISOString()||null,completedAtIso:null,allowanceBusinessHours:allowance,deadlineIso:deadline?.toISOString()||null,timezoneSnapshot:config.timezone,businessStartSnapshot:config.businessStart,businessEndSnapshot:config.businessEnd,workingDaysSnapshot:[...config.workingDays],businessDayHoursSnapshot:9,effectiveSeveritySnapshot:severity,outcome:start?SLA_OUTCOMES.PENDING:SLA_OUTCOMES.UNKNOWN,breachedAtIso:null,breachCategoryId:null,breachCategoryLabelSnapshot:null,lateCompletionExplanation:null,otherBreachReason:null,notificationsSent:[],ownershipHistory:[makeOwnershipEntry(owner,reason,start?.toISOString())]};}
function slaAttemptOutcome(a,now=new Date()){if(a.breachedAtIso||a.outcome===SLA_OUTCOMES.NONCOMPLIANT)return SLA_OUTCOMES.NONCOMPLIANT;const d=validV101Date(a.deadlineIso),done=validV101Date(a.completedAtIso);if(!d||!validV101Date(a.startedAtIso))return SLA_OUTCOMES.UNKNOWN;if(done)return done<=d?SLA_OUTCOMES.COMPLIANT:SLA_OUTCOMES.NONCOMPLIANT;return now>d?SLA_OUTCOMES.NONCOMPLIANT:SLA_OUTCOMES.PENDING;}
function refreshSlaAttempt(a,now=new Date()){const outcome=slaAttemptOutcome(a,now);return outcome===SLA_OUTCOMES.NONCOMPLIANT&&!a.breachedAtIso?{...a,outcome,breachedAtIso:now.toISOString()}:{...a,outcome};}
function completeSlaAttempt(a,completedAtIso,reason,breach){const at=validV101Date(completedAtIso)||new Date();let next=refreshSlaAttempt({...a,completedAtIso:at.toISOString()},at);if(next.outcome===SLA_OUTCOMES.NONCOMPLIANT&&!a.migrationBaselined){if(!breach?.categoryLabel)throw new Error("Breach category is required.");if(String(breach.explanation||"").trim().length<10)throw new Error("Late Completion Explanation must contain at least 10 characters.");if(breach.categoryLabel==="Other"&&String(breach.otherReason||"").trim().length<10)throw new Error("Other reason must contain at least 10 characters.");}return {...next,completionReason:reason,breachCategoryId:breach?.categoryId||null,breachCategoryLabelSnapshot:breach?.categoryLabel||null,lateCompletionExplanation:breach?.explanation?.trim()||null,otherBreachReason:breach?.otherReason?.trim()||null};}
function activeSlaAttempt(e){return [...safeArray(e.slaAttempts)].reverse().find(a=>!a.completedAtIso)||null;}
function closeActiveSlaAttempt(e,at,reason,breach){const active=activeSlaAttempt(e);return active?{...e,slaAttempts:safeArray(e.slaAttempts).map(a=>a.id===active.id?completeSlaAttempt(a,at,reason,breach):a)}:e;}
function appendStageAttempt(e,stage,owner,at,config,severity,reason){const allowance=allowanceForStage(stage,severity,config);return {...e,slaAttempts:[...safeArray(e.slaAttempts),makeSlaAttempt(e,stage,owner,at,allowance,config,severity,reason)]};}
const REWORK_EDITABLE_FIELDS=[["mrn","MRN"],["encounterType","Encounter type"],["encounterDateTime","Encounter Date/Time"],["sourceReference","Recording / source reference"],["overallComment","Overall evaluation comment"],["cn","Care Navigator"]];
function diffEvaluationVersions(prior,next){
  if(!prior||!next)return [];
  const changed=[];
  REWORK_EDITABLE_FIELDS.forEach(([key,label])=>{if(String(prior[key]??"")!==String(next[key]??""))changed.push(label);});
  const priorResults=new Map(safeArray(prior.detail?.results).map(r=>[r.code,r]));
  const nextResults=new Map(safeArray(next.detail?.results).map(r=>[r.code,r]));
  const codes=new Set([...priorResults.keys(),...nextResults.keys()]);
  const ratings=[],comments=[],evidence=[],naJust=[];
  codes.forEach(code=>{const a=priorResults.get(code)||{},b=nextResults.get(code)||{};
    if(String(a.rating??"")!==String(b.rating??""))ratings.push(code);
    if(String(a.comment??"")!==String(b.comment??""))comments.push(code);
    if(String(a.evidenceTimestamp??"")!==String(b.evidenceTimestamp??""))evidence.push(code);
    if(String(a.naJustification??"")!==String(b.naJustification??""))naJust.push(code);});
  if(ratings.length)changed.push(`Rubric ratings (${ratings.sort().join(", ")})`);
  if(comments.length)changed.push(`Rubric comments (${comments.sort().join(", ")})`);
  if(evidence.length)changed.push(`Evidence timestamps (${evidence.sort().join(", ")})`);
  if(naJust.length)changed.push(`N/A justifications (${naJust.sort().join(", ")})`);
  const flagSet=x=>new Set([...safeArray(x.redFlags),...safeArray(x.criticalFlags)].map(f=>f.code));
  const pf=flagSet(prior),nf=flagSet(next);
  const added=[...nf].filter(c=>!pf.has(c)),removed=[...pf].filter(c=>!nf.has(c));
  if(added.length)changed.push(`Flags added (${added.sort().join(", ")})`);
  if(removed.length)changed.push(`Flags removed (${removed.sort().join(", ")})`);
  return changed;
}
function makeEvaluationVersion(e,reason,actor){return {id:makeV101Id("EVV"),evaluationId:e.id,versionNumber:safeArray(e.versions).length+1,reason,actorUserId:actor?.id||null,actorName:actor?.name||actor||"System",createdAtIso:new Date().toISOString(),snapshot:JSON.parse(JSON.stringify({...e,versions:undefined,slaAttempts:safeArray(e.slaAttempts).map(a=>({...a,notificationsSent:undefined}))}))};}
function recurrenceIdentityFor(e,f){return `${e.programCode||e.programName||"UNKNOWN"}__${e.cnId?`id:${e.cnId}`:`name:${String(e.cn||"").trim().toLowerCase()}`}__${f.code}`;}
// === V1.103: sequential Evaluation IDs ===
const EVALUATION_ID_PREFIX = "EV";
function parseEvaluationNumber(id){const m=/^EV-(\d+)$/.exec(String(id||""));if(!m||m[1].length>=7)return null;return parseInt(m[1],10);}
function evaluationIdsInUse(data){return new Set([...safeArray(data?.evaluations).map(e=>e.id),...safeArray(data?.deletedRecords).filter(d=>d.type==="Evaluation").map(d=>d.entityId||d.snapshot?.id)].filter(Boolean));}
function highestEvaluationNumber(data){return [...evaluationIdsInUse(data)].reduce((max,id)=>{const n=parseEvaluationNumber(id);return n!==null&&n>max?n:max;},0);}
function allocateEvaluationId(data){const taken=evaluationIdsInUse(data);let next=Math.max(Number(data?.sequences?.evaluation?.lastNumber)||0,highestEvaluationNumber(data));let id;do{next+=1;id=`${EVALUATION_ID_PREFIX}-${next}`;}while(taken.has(id));return {id,lastNumber:next};}
function ensureEvaluationSequence(data){const high=Math.max(Number(data?.sequences?.evaluation?.lastNumber)||0,highestEvaluationNumber(data));return {...data,sequences:{...(data?.sequences||{}),evaluation:{prefix:EVALUATION_ID_PREFIX,lastNumber:high,padding:0}}};}
function migrateV101Full(input){const data=JSON.parse(JSON.stringify(input||{}));if(safeArray(data.migrations).some(m=>m.id===V10_1_FULL_MIGRATION_ID&&m.status==="Applied"))return data;return {...data,evaluations:safeArray(data.evaluations).map(e=>({...e,slaAttempts:safeArray(e.slaAttempts).map(a=>({...a,notificationsSent:safeArray(a.notificationsSent),ownershipHistory:safeArray(a.ownershipHistory),correctionHistory:safeArray(a.correctionHistory),supplementalNotes:safeArray(a.supplementalNotes),provisionalState:a.completedAtIso?"Finalized":"Provisional / Active"})),versions:safeArray(e.versions),reworkHistory:safeArray(e.reworkHistory),administrativeReopenings:safeArray(e.administrativeReopenings),encounterCorrectionHistory:safeArray(e.encounterCorrectionHistory),recurrenceAdjustmentHistory:safeArray(e.recurrenceAdjustmentHistory),careNavigatorCorrectionHistory:safeArray(e.careNavigatorCorrectionHistory),timeToSubmitHistory:safeArray(e.timeToSubmitHistory),encounterDateTimeFirstEnteredAtIso:e.encounterDateTimeFirstEnteredAtIso||null,qasSubmissionState:e.qasSubmissionState||(e.encounterDateTime?"Active":"SLA Start Missing"),currentVersionNumber:e.currentVersionNumber||safeArray(e.versions).length})),slaConfigurationHistory:safeArray(data.slaConfigurationHistory),unknownSlaCases:safeArray(data.unknownSlaCases),notificationLedger:safeArray(data.notificationLedger),scheduledActivations:safeArray(data.scheduledActivations),migrations:[...safeArray(data.migrations),{id:V10_1_FULL_MIGRATION_ID,status:"Applied",appliedAtIso:new Date().toISOString()}],auditEvents:[{id:makeV101Id("AUD-MIG"),entityType:"Data Migration",entityId:V10_1_FULL_MIGRATION_ID,action:"V10.1 Phases 4-9 Migration Applied",actor:"System",role:"System",timestamp:new Date().toLocaleString(),details:"Remaining V10.1 structures initialized without retroactive notifications."},...safeArray(data.auditEvents)]};}
function processScheduledSlaActivations(input){const data=JSON.parse(JSON.stringify(input||{})),now=Date.now();let changed=false,configs=safeArray(data.programSlaConfigs),history=safeArray(data.slaConfigurationHistory),notifications=safeArray(data.notifications);const requests=safeArray(data.slaConfigurationRequests).map(r=>{if(!["Approved","Scheduled"].includes(r.status)||!r.activationAtIso||new Date(r.activationAtIso).getTime()>now)return r;const prior=configs.find(c=>c.programCode===r.programCode)||null,next={...r.proposedConfig,id:prior?.id||`SLA-${r.programCode}`,programCode:r.programCode,version:(prior?.version||0)+1,status:"Active",activeFromUtc:r.activationAtIso};configs=[...configs.filter(c=>c.programCode!==r.programCode),next];history=[{id:makeV101Id("SLAH"),programCode:r.programCode,requestId:r.id,priorConfig:prior,newConfig:next,activatedAtIso:new Date().toISOString(),activatedBy:"System"},...history];const program=data.programs?.find(p=>p.code===r.programCode);safeArray(data.users).filter(u=>u.status==="Active"&&(u.role==="Administrator"||(["Program Director","QA Lead","Operational Lead"].includes(u.role)&&u.programs?.includes(program?.name)))).forEach(u=>notifications.unshift(makeNotification(u.id,`SLA settings for ${program?.name||r.programCode} are now active.`,r.id)));changed=true;return {...r,status:"Activated",activatedAtIso:new Date().toISOString()};});return changed?{...data,programSlaConfigs:configs,slaConfigurationRequests:requests,slaConfigurationHistory:history,notifications}:data;}
function applyBreachCategorySet(categories,set){const others=safeArray(categories).filter(c=>c.programCode!==set.programCode);return [...others,...safeArray(set.proposedCategories)];}
function processScheduledBreachCategorySets(input){const data=JSON.parse(JSON.stringify(input||{}));const now=Date.now();let changed=false;let categories=safeArray(data.breachCategories);let notifications=safeArray(data.notifications);let ledger=safeArray(data.notificationLedger);const sets=safeArray(data.breachCategoryChangeSets).map(set=>{if(set.direct)return set;if(!["Approved","Scheduled"].includes(set.status)||!set.activationAtIso||new Date(set.activationAtIso).getTime()>now)return set;categories=applyBreachCategorySet(categories,set);changed=true;const program=data.programs?.find(p=>p.code===set.programCode);const notes=dedupeNotifications(safeArray(data.users).filter(u=>u.status==="Active"&&(u.role==="Administrator"||(["Program Director","QA Lead","Operational Lead"].includes(u.role)&&u.programs?.includes(program?.name)))).map(u=>makeNotification(u.id,`Breach category change set is now active for ${program?.name||set.programCode}.`,set.id)),null);notifications=[...notes,...notifications];ledger=[...ledgerEntriesFor(notes,"Governance Breach Categories Activated","Breach Category Change Set",set.id,set.programCode,null),...ledger];return {...set,status:"Activated",activatedAtIso:new Date().toISOString()};});return changed?{...data,breachCategories:categories,breachCategoryChangeSets:sets,notifications,notificationLedger:ledger}:data;}
function processScheduledActivations(input){return processScheduledBreachCategorySets(processScheduledSlaActivations(input));}
function correctUnknownAttempt(evaluationId,attemptId,correction,actor,data){return {...data,evaluations:safeArray(data.evaluations).map(e=>e.id!==evaluationId?e:{...e,slaAttempts:safeArray(e.slaAttempts).map(a=>{if(a.id!==attemptId)return a;const cfg={timezone:correction.timezone||a.timezoneSnapshot||DEFAULT_TIMEZONE,businessStart:a.businessStartSnapshot||"09:00",businessEnd:a.businessEndSnapshot||"18:00",workingDays:a.workingDaysSnapshot||[1,2,3,4,5]},start=validV101Date(correction.startedAtIso||a.startedAtIso),deadline=start?addBusinessHours(start,a.allowanceBusinessHours||9,cfg):null,corrected={...a,startedAtIso:start?.toISOString()||null,deadlineIso:deadline?.toISOString()||null,correctionHistory:[...safeArray(a.correctionHistory),{actor:actor?.name||actor,atIso:new Date().toISOString(),reason:correction.reason,prior:{startedAtIso:a.startedAtIso,deadlineIso:a.deadlineIso}}]};const next=refreshSlaAttempt(corrected);return a.outcome===SLA_OUTCOMES.NONCOMPLIANT?{...next,outcome:SLA_OUTCOMES.NONCOMPLIANT,breachedAtIso:a.breachedAtIso||new Date().toISOString()}:next;})})};}
function migrateToV101(input){const data=JSON.parse(JSON.stringify(input||{}));if(safeArray(data.migrations).some(m=>m.id===V10_1_MIGRATION_ID&&m.status==="Applied"))return data;const configs=safeArray(data.programSlaConfigs).length?data.programSlaConfigs:safeArray(data.programs).map(p=>makeProgramSlaConfig(p,data.settings?.timezone));const flags=safeArray(data.flags).map(f=>({...f,severity:f.severity||CANONICAL_SEED_SEVERITIES[f.code]||null}));const evaluations=safeArray(data.evaluations).map(e=>{let x={...e,redFlags:safeArray(e.redFlags).map(f=>({...f,severitySnapshot:f.severitySnapshot||CANONICAL_SEED_SEVERITIES[f.code]||null})),criticalFlags:safeArray(e.criticalFlags).map(f=>({...f,severitySnapshot:f.severitySnapshot||CANONICAL_SEED_SEVERITIES[f.code]||null})),slaAttempts:safeArray(e.slaAttempts),versions:safeArray(e.versions),reworkHistory:safeArray(e.reworkHistory),administrativeReopenings:safeArray(e.administrativeReopenings)};const config=configs.find(c=>c.programCode===x.programCode)||configs[0];if(!x.slaAttempts.length&&config){const legacy=[];const add=(stage,start,end,owner,severity)=>{if(!start)return;let a=makeSlaAttempt(x,stage,owner,start,allowanceForStage(stage,severity||"Meets Standard",config),config,severity,"V9 migration baseline");a.migrationBaselined=true;if(end)a=completeSlaAttempt(a,end,"Migrated completed stage",null);legacy.push(a);};add(SLA_STAGE_TYPES.QA_LEAD_REVIEW,x.submittedAtIso,x.assignedToOpsAtIso||x.closedAtIso,x.owner,computeEffectiveSeverity(x));add(SLA_STAGE_TYPES.OPS_COACHING,x.assignedToOpsAtIso,x.coachingSubmittedAtIso,x.assignedTo||x.owner,null);add(SLA_STAGE_TYPES.QA_LEAD_VERIFICATION,x.coachingSubmittedAtIso,x.closedAtIso,"QA Lead",null);x.slaAttempts=legacy;}if(!x.versions.length&&x.status!=="Open / Draft")x.versions=[makeEvaluationVersion(x,"V10.1 migration baseline","System")];x.recurrenceIdentities=[...x.redFlags,...x.criticalFlags].map(f=>recurrenceIdentityFor(x,f));return x;});return {...data,schemaVersion:DATA_SCHEMA_VERSION,flags,evaluations,programSlaConfigs:configs,breachCategories:safeArray(data.breachCategories).length?data.breachCategories:safeArray(data.programs).flatMap(p=>DEFAULT_BREACH_CATEGORY_LABELS.map((label,i)=>({id:`BREACH-${p.code}-${i+1}`,programCode:p.code,label,active:true,mandatory:label==="Other"}))),slaConfigurationRequests:safeArray(data.slaConfigurationRequests),slaConfigurationHistory:safeArray(data.slaConfigurationHistory),breachCategoryChangeSets:safeArray(data.breachCategoryChangeSets),unknownSlaCases:safeArray(data.unknownSlaCases),notificationLedger:safeArray(data.notificationLedger),scheduledActivations:safeArray(data.scheduledActivations),migrations:[...safeArray(data.migrations),{id:V10_1_MIGRATION_ID,status:"Applied",appliedAtIso:new Date().toISOString()}],auditEvents:[{id:makeV101Id("AUD-MIG"),entityType:"Data Migration",entityId:V10_1_MIGRATION_ID,action:"V10.1 Phases 1-3 Migration Applied",actor:"System",role:"System",timestamp:new Date().toLocaleString(),details:"Persistent SLA attempts, evaluation versions, program SLA settings, breach categories, and program-safe recurrence identities initialized without retroactive notifications."},...safeArray(data.auditEvents)]};}
// Override V9 derived SLA display with persisted V10.1 attempts.
function getSlaInfo(evaluation, timezone) { const a=activeSlaAttempt(evaluation); if(!a)return null; const config={timezone:a.timezoneSnapshot||timezone,businessStart:a.businessStartSnapshot||"09:00",businessEnd:a.businessEndSnapshot||"18:00",workingDays:a.workingDaysSnapshot||[1,2,3,4,5]}; const remaining=businessHoursBetween(new Date(),a.deadlineIso,config); const outcome=slaAttemptOutcome(a); const threshold=a.allowanceBusinessHours===2?2:a.allowanceBusinessHours===9?4.5:9; const status=outcome===SLA_OUTCOMES.UNKNOWN||remaining===null?"Unknown":outcome===SLA_OUTCOMES.NONCOMPLIANT?"Overdue":remaining<=threshold?"Due Soon":"On Track"; const labels={qas_submission:"QAS Evaluation Submission",qas_rework:"QAS Rework",qa_lead_review:"QA Lead Review",ops_coaching:"Ops Coaching Turnaround",qa_lead_verification:"QA Lead Verification & Closure"}; return {stageKey:a.stageType,stageLabel:labels[a.stageType]||a.stageType,deadlineIso:a.deadlineIso,status,attemptId:a.id}; }


const ToastContext = createContext(null);
const TOAST_TONES = {
  success: { icon: CheckCircle2, cls: "border-[#34C759]/30 bg-white text-[#1F8B3B]", iconCls: "text-[#34C759]" },
  error: { icon: AlertCircle, cls: "border-[#FF3B30]/30 bg-white text-[#D70015]", iconCls: "text-[#FF3B30]" },
  info: { icon: Info, cls: "border-[#1B61C9]/30 bg-white text-[#1B61C9]", iconCls: "text-[#1B61C9]" },
};
function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback(id => setToasts(prev => prev.filter(t => t.id !== id)), []);
  const pushToast = useCallback((message, tone = "success") => {
    const id = `TOAST-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev, { id, message, tone }]);
    setTimeout(() => dismiss(id), 4500);
  }, [dismiss]);
  return <ToastContext.Provider value={{ pushToast }}>
    {children}
    <div aria-live="polite" aria-atomic="true" className="fixed bottom-4 right-4 z-[100] flex w-80 flex-col gap-2">
      {toasts.map(t => {
        const tone = TOAST_TONES[t.tone] || TOAST_TONES.info;
        const Icon = tone.icon;
        return <div key={t.id} role="status" className={`flex items-start gap-2 ${RADIUS.panel} border px-3 py-2.5 text-sm ${tone.cls}`}>
          <Icon size={16} className={`mt-0.5 shrink-0 ${tone.iconCls}`}/>
          <p className="flex-1 leading-snug">{t.message}</p>
          <button type="button" aria-label="Dismiss notification" onClick={() => dismiss(t.id)} className="shrink-0 text-slate-400 hover:text-slate-600"><X size={14}/></button>
        </div>;
      })}
    </div>
  </ToastContext.Provider>;
}
function useToast() {
  const ctx = useContext(ToastContext);
  return ctx || { pushToast: () => {} };
}

function Modal({ title, onClose, children, widthClass = "max-w-md" }) {
  const containerRef = useRef(null);
  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const container = containerRef.current;
    const focusables = () => container?.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    const first = focusables()?.[0];
    first?.focus();
    const handleKeyDown = e => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab") return;
      const nodes = focusables();
      if (!nodes || nodes.length === 0) return;
      const firstEl = nodes[0], lastEl = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => { document.removeEventListener("keydown", handleKeyDown); previouslyFocused?.focus(); };
  }, [onClose]);
  return <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={containerRef} role="dialog" aria-modal="true" aria-labelledby="modal-title" className={`w-full ${widthClass} ${RADIUS.card} border border-slate-200 bg-white shadow-lg`}>
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <h2 id="modal-title" className="text-base font-bold text-slate-900">{title}</h2>
        <button type="button" aria-label="Close dialog" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={16}/></button>
      </div>
      <div className="max-h-[75vh] overflow-y-auto p-5">{children}</div>
    </div>
  </div>;
}

function Breadcrumbs({ items }) {
  return <nav aria-label="Breadcrumb" className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-500">
    <Home size={13} className="text-slate-400"/>
    {items.map((item, idx) => <span key={idx} className="flex items-center gap-1.5">
      <ChevronRight size={12} className="text-slate-300"/>
      {item.onClick ? <button type="button" onClick={item.onClick} className="text-[#1B61C9] hover:underline">{item.label}</button> : <span className={idx === items.length - 1 ? "font-semibold text-slate-700" : ""}>{item.label}</span>}
    </span>)}
  </nav>;
}

function PageTabs({ tabs, active, onChange }) {
  return <div className="flex gap-2 border-b border-slate-200">
    {tabs.map(t => <button type="button" key={t.key} onClick={() => onChange(t.key)} className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-semibold transition ${active === t.key ? "border-[#1B61C9] text-[#1B61C9]" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
      {t.icon && <t.icon size={14}/>}{t.label}
    </button>)}
  </div>;
}

function BulkActionBar({ count, onClear, actions = [] }) {
  if (!count) return null;
  return <div className={`sticky top-[calc(4rem+1px)] z-20 flex flex-wrap items-center justify-between gap-3 border border-[#1B61C9]/30 bg-[#1B61C9]/5 px-3.5 py-2.5 ${RADIUS.panel}`}>
    <div className="flex items-center gap-2 text-sm font-semibold text-[#1B61C9]">
      <CheckCircle2 size={16}/> {count} selected
      <button type="button" onClick={onClear} className="ml-1 text-xs font-medium text-slate-500 underline hover:text-slate-700">Clear</button>
    </div>
    <div className="flex flex-wrap gap-2">
      {actions.map(a => <Button key={a.key} size="sm" variant={a.variant || "outline"} className={a.className} disabled={!!a.disabledReason} title={a.disabledReason || undefined} onClick={a.onClick}>
        {a.icon ? <a.icon size={14}/> : null} {a.label}
      </Button>)}
    </div>
  </div>;
}

function DataTable({ columns, rows, renderRow, rowKey = row => row.id, pageSize = 8, initialSort = null, emptyMessage = "No records found.", selectable = false, selectedIds, onSelectionChange, density = "dense" }) {
  const [sortKey, setSortKey] = useState(initialSort?.key || null);
  const [sortDir, setSortDir] = useState(initialSort?.dir || "asc");
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [rows.length]);

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") return sortDir === "asc" ? av - bv : bv - av;
      return sortDir === "asc" ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
    });
    return copy;
  }, [rows, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = sorted.slice((safePage - 1) * pageSize, safePage * pageSize);

  const toggleSort = key => {
    if (sortKey === key) setSortDir(d => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
  };

  const selectedSet = selectedIds || new Set();
  const pageIds = pageRows.map(rowKey);
  const allPageSelected = selectable && pageIds.length > 0 && pageIds.every(id => selectedSet.has(id));
  const toggleRow = id => {
    if (!onSelectionChange) return;
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id); else next.add(id);
    onSelectionChange(next);
  };
  const toggleAllOnPage = () => {
    if (!onSelectionChange) return;
    const next = new Set(selectedSet);
    if (allPageSelected) pageIds.forEach(id => next.delete(id));
    else pageIds.forEach(id => next.add(id));
    onSelectionChange(next);
  };

  const cellPad = density === "dense" ? "px-3 py-1.5" : "p-3";
  const headPad = density === "dense" ? "px-3 py-2" : "p-3";

  return <div className={`overflow-hidden border border-slate-200 bg-white ${RADIUS.panel}`}>
    <div className="max-h-[560px] overflow-auto">
      <table className="w-full text-[13px]">
        <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-slate-500">
          <tr className="text-left text-[11px] font-semibold uppercase tracking-wide">
            {selectable && <th scope="col" className={`w-9 ${headPad}`}>
              <input type="checkbox" aria-label="Select all rows on this page" checked={allPageSelected} onChange={toggleAllOnPage} className="h-3.5 w-3.5 cursor-pointer accent-[#1B61C9]"/>
            </th>}
            {columns.map(col => <th key={col.key} scope="col" className={`${headPad} ${col.className || ""} ${col.sortable ? "cursor-pointer select-none hover:text-slate-800" : ""}`}>
              {col.sortable ? <button type="button" className="inline-flex items-center gap-1 text-left text-inherit" onClick={() => toggleSort(col.key)} aria-label={`Sort by ${col.label}`}>
                {col.label}
                {sortKey === col.key ? (sortDir === "asc" ? <ChevronUp size={12}/> : <ChevronDown size={12}/>) : <span className="opacity-30"><ChevronDown size={12}/></span>}
              </button> : col.label}
            </th>)}
          </tr>
        </thead>
        <tbody>{pageRows.map(row => {
          const id = rowKey(row);
          const selected = selectedSet.has(id);
          const checkboxCell = selectable
            ? <td key="__select" className={`w-9 ${cellPad}`} onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={`Select row ${id}`} checked={selected} onChange={() => toggleRow(id)} className="h-3.5 w-3.5 cursor-pointer accent-[#1B61C9]"/></td>
            : null;
          return <React.Fragment key={id}>{renderRow(row, { selected, toggle: () => toggleRow(id), checkboxCell })}</React.Fragment>;
        })}</tbody>
      </table>
    </div>
    {sorted.length === 0 && <div className="p-10 text-center text-sm text-slate-500">{emptyMessage}</div>}
    {sorted.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-500">
      <span>Showing {(safePage - 1) * pageSize + 1}{ENDASH}{Math.min(safePage * pageSize, sorted.length)} of {sorted.length}</span>
      <div className="flex items-center gap-1">
        <button type="button" disabled={safePage === 1} onClick={() => setPage(p => Math.max(1, p - 1))} aria-label="Previous page" className={`border px-2 py-1 ${RADIUS.control} disabled:cursor-not-allowed disabled:opacity-40 hover:bg-white`}><ChevronLeft size={14}/></button>
        <span className="px-1 font-medium text-slate-600">Page {safePage} of {totalPages}</span>
        <button type="button" disabled={safePage === totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))} aria-label="Next page" className={`border px-2 py-1 ${RADIUS.control} disabled:cursor-not-allowed disabled:opacity-40 hover:bg-white`}><ChevronRight size={14}/></button>
      </div>
    </div>}
  </div>;
}

function useHashRoute(section, setSection, roleNav, subId) {
  useEffect(() => {
    const applyFromHash = () => {
      const raw = window.location.hash.replace(/^#\/?/, "");
      const [id] = raw.split("/");
      if (id && roleNav.some(([navId]) => navId === id)) setSection(id);
    };
    window.addEventListener("hashchange", applyFromHash);
    applyFromHash();
    return () => window.removeEventListener("hashchange", applyFromHash);
  }, [roleNav]);

  useEffect(() => {
    if (!section) return;
    const path = subId ? `#/${section}/${subId}` : `#/${section}`;
    if (window.location.hash !== path) window.history.replaceState(null, "", path);
    const label = (roleNav.find(([id]) => id === section) || [])[1] || "Workspace";
    document.title = `CARE NETWORK QA ${MIDDOT} ${label}`;
  }, [section, subId, roleNav]);
}

function toCSV(rows, columns) {
  const escape = v => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map(c => escape(c.label)).join(",");
  const lines = rows.map(row => columns.map(c => escape(row[c.key])).join(","));
  return [header, ...lines].join("\n");
}
function downloadCSV(filename, csvText) {
  try {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
function openCSVInNewTab(csvText) {
  try {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const opened = window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return !!opened;
  } catch {
    return false;
  }
}
async function copyCSVToClipboard(csvText) {
  try {
    await navigator.clipboard.writeText(csvText);
    return true;
  } catch {
    return false;
  }
}
async function exportCSVWithFallback(filename, csvText) {
  if (downloadCSV(filename, csvText)) return { ok: true, method: "download" };
  if (openCSVInNewTab(csvText)) return { ok: true, method: "newtab" };
  if (await copyCSVToClipboard(csvText)) return { ok: true, method: "clipboard" };
  return { ok: false, method: null };
}
function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const splitLine = line => {
    const out = []; let cur = ""; let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cur += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ",") { out.push(cur); cur = ""; }
        else cur += ch;
      }
    }
    out.push(cur);
    return out;
  };
  const headers = splitLine(lines[0]).map(h => h.trim());
  const rows = lines.slice(1).map(line => {
    const cells = splitLine(line);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (cells[i] || "").trim(); });
    return obj;
  });
  return { headers, rows };
}

function buildProgramLookup(programs) {
  const map = new Map();
  programs.forEach(p => {
    if (p.name) map.set(String(p.name).trim().toLowerCase(), p.name);
    if (p.code) map.set(String(p.code).trim().toLowerCase(), p.name);
  });
  return map;
}
function resolveProgramTokens(rawValue, lookup) {
  const tokens = String(rawValue || "").split(/[;|]/).map(t => t.trim()).filter(Boolean);
  const resolved = []; const unresolved = [];
  tokens.forEach(t => {
    const match = lookup.get(t.toLowerCase());
    if (match) { if (!resolved.includes(match)) resolved.push(match); }
    else unresolved.push(t);
  });
  return { resolved, unresolved };
}

const DEFAULT_CLASSIFICATION_THRESHOLDS = [
  { key: "meets", label: "Meets Standard", min: 85, tone: "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]", dot: "bg-[#34C759]" },
  { key: "medium", label: "Medium", min: 75, tone: "border-[#FFCC00]/40 bg-[#FFCC00]/10 text-[#8A6D00]", dot: "bg-[#FFCC00]" },
  { key: "high", label: "High", min: 65, tone: "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]", dot: "bg-[#FF9500]" },
  { key: "critical", label: "Critical", min: 0, tone: "border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#D70015]", dot: "bg-[#FF3B30]" },
];
function classifyScore(thresholds, score) {
  const list = (Array.isArray(thresholds) && thresholds.length ? thresholds : DEFAULT_CLASSIFICATION_THRESHOLDS);
  const sorted = [...list].sort((a, b) => b.min - a.min);
  const numericScore = Number(score) || 0;
  return sorted.find(t => numericScore >= t.min) || sorted[sorted.length - 1];
}
function ClassificationBadge({ classification, size = "sm" }) {
  if (!classification) return <span className="text-xs text-slate-400">{EMDASH}</span>;
  const padding = size === "lg" ? "px-2.5 py-1 text-sm" : "px-2 py-0.5 text-xs";
  return <span className={`inline-flex items-center gap-1.5 ${RADIUS.pill} border font-semibold ${padding} ${classification.tone || "border-slate-200 bg-slate-50 text-slate-600"}`}>
    <span className={`h-1.5 w-1.5 rounded-full ${classification.dot || "bg-slate-400"}`}/>
    {classification.label}
  </span>;

}
function isHighOrCritical(classification) {
  return classification?.key === "high" || classification?.key === "critical";
}

function parseEvalDate(value) {
if (value === null || value === undefined || value === "") return null;
const d = new Date(value);
return Number.isNaN(d.getTime()) ? null : d;
}

function buildClassificationTrend(evaluations, periodMode) {
  const buckets = {};
  evaluations.forEach(e => {
    if (!e.scoreClassification) return;
    const d = parseEvalDate(e.updated);
    if (!d) return;
    const key = periodMode === "month"
      ? d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
      : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const sortKey = periodMode === "month" ? `${d.getFullYear()}-${String(d.getMonth()).padStart(2, "0")}` : d.toISOString().slice(0, 10);
    if (!buckets[key]) buckets[key] = { key, sortKey, meets: 0, medium: 0, high: 0, critical: 0, total: 0 };
    const classKey = e.scoreClassification.key;
    if (buckets[key][classKey] !== undefined) buckets[key][classKey]++;
    buckets[key].total++;
  });
  return Object.values(buckets).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}

function makeNotification(recipientUserId, message, entityId) {
  return { id: `NOTIF-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, recipientUserId, message, entityId, read: false, timestamp: new Date().toISOString() };
}
function notifyProgramQALeads(users, programName, message, entityId) {
  return users
    .filter(u => u.role === "QA Lead" && u.status === "Active" && (u.programs || []).includes(programName))
    .map(u => makeNotification(u.id, message, entityId));
}
function notifyUserByName(users, name, message, entityId) {
  const match = users.find(u => u.name === name && u.status === "Active");
  return match ? [makeNotification(match.id, message, entityId)] : [];
}
function notifyProgramOperationalLeads(users, programName, message, entityId) {
  return users
    .filter(u => u.role === "Operational Lead" && u.status === "Active" && (u.programs || []).includes(programName))
    .map(u => makeNotification(u.id, message, entityId));
}
function notificationKey(type,entityId,recipientUserId){return `${type}:${entityId}:${recipientUserId}`;}
function dedupeNotifications(list=[],actorUserId=null){const seen=new Set();return list.filter(n=>n.recipientUserId!==actorUserId&&!seen.has(n.recipientUserId)&&(seen.add(n.recipientUserId),true));}
function ledgerEntriesFor(notifications,type,entityType,entityId,programCode,actorUserId,attemptId=null){return notifications.map(n=>{const resolvedEntityId=entityId??n.entityId??null;return {id:makeV101Id("NLG"),type,recipientUserId:n.recipientUserId,actorUserId:actorUserId||null,entityType,entityId:resolvedEntityId,attemptId,programCode,sentAtIso:new Date().toISOString(),deduplicationKey:notificationKey(type,attemptId||resolvedEntityId,n.recipientUserId)};});}
function reassignActiveAttempt(evaluation,newOwner,actor,reason){const active=activeSlaAttempt(evaluation);if(!active)return evaluation;const at=new Date().toISOString(),overdue=slaAttemptOutcome(active)===SLA_OUTCOMES.NONCOMPLIANT;const history=safeArray(active.ownershipHistory).map((h,i,a)=>i===a.length-1&&!h.releasedAtIso?{...h,releasedAtIso:at}:h);return {...evaluation,owner:newOwner?.name||newOwner,slaAttempts:safeArray(evaluation.slaAttempts).map(a=>a.id===active.id?{...a,ownershipHistory:[...history,{...makeOwnershipEntry(newOwner,reason,at),assignedByUserId:actor?.id||null,assignedByName:actor?.name||actor||"System",alreadyOverdueAtAssignment:overdue}]}:a)};}
function latestFormalSnapshot(e){const v=safeArray(e.versions).at(-1);return v?.snapshot?{...e,...v.snapshot,versions:e.versions,slaAttempts:e.slaAttempts}:e;}
function periodRangeKeys(key,timeZone=DEFAULT_TIMEZONE,now=new Date()){const p=v101ZonedParts(now,timeZone);if(!p)return [null,null];const pad=n=>String(n).padStart(2,"0");const key1=(y,m,d)=>`${y}-${pad(m)}-${pad(d)}`;const lastDay=(y,m)=>new Date(Date.UTC(y,m,0)).getUTCDate();const y=p.year,m=p.month;
  if(key==="currentMonth")return [key1(y,m,1),key1(y,m,lastDay(y,m))];
  if(key==="previousMonth"){const py=m===1?y-1:y,pm=m===1?12:m-1;return [key1(py,pm,1),key1(py,pm,lastDay(py,pm))];}
  if(key==="currentQuarter"){const qs=Math.floor((m-1)/3)*3+1,qe=qs+2;return [key1(y,qs,1),key1(y,qe,lastDay(y,qe))];}
  if(key==="previousQuarter"){let qs=Math.floor((m-1)/3)*3+1-3,py=y;if(qs<1){qs+=12;py-=1;}const qe=qs+2;return [key1(py,qs,1),key1(py,qe,lastDay(py,qe))];}
  if(key==="currentYear")return [key1(y,1,1),key1(y,12,31)];
  return [null,null];}
function zonedDateKey(value,timeZone){const p=v101ZonedParts(value,timeZone||DEFAULT_TIMEZONE);return p?`${p.year}-${String(p.month).padStart(2,"0")}-${String(p.day).padStart(2,"0")}`:null;}
function dateKeyInRange(key,from,to){return !!key&&(!from||key>=from)&&(!to||key<=to);}
function makeTimeToSubmitSnapshot(e,data,calculatedAtIso=new Date().toISOString()){if(!e.encounterDateTime||!e.submittedAtIso)return null;const a=safeArray(e.slaAttempts).find(x=>x.stageType===SLA_STAGE_TYPES.QAS_SUBMISSION);const cfg={timezone:a?.timezoneSnapshot||getProgramSlaConfig(data,e).timezone,businessStart:a?.businessStartSnapshot||getProgramSlaConfig(data,e).businessStart,businessEnd:a?.businessEndSnapshot||getProgramSlaConfig(data,e).businessEnd,workingDays:a?.workingDaysSnapshot||getProgramSlaConfig(data,e).workingDays};return {encounterDateTime:e.encounterDateTime,initialSubmissionAtIso:e.submittedAtIso,timezoneSnapshot:cfg.timezone,businessStartSnapshot:cfg.businessStart,businessEndSnapshot:cfg.businessEnd,workingDaysSnapshot:[...cfg.workingDays],businessHours:businessHoursBetween(e.encounterDateTime,e.submittedAtIso,cfg),calculatedAtIso};}
function eligibleOwnersForAttempt(data,evaluation,attempt){const program=data.programs.find(p=>p.code===evaluation.programCode);const roles=attempt.stageType===SLA_STAGE_TYPES.OPS_COACHING?["Operational Personnel"]:[SLA_STAGE_TYPES.QAS_SUBMISSION,SLA_STAGE_TYPES.QAS_REWORK].includes(attempt.stageType)?["QAS"]:["QA Lead"];return safeArray(data.users).filter(u=>u.status==="Active"&&roles.includes(u.role)&&(u.role==="Administrator"||(u.programs||[]).includes(program?.name)));}
function missingOwnerReason(data,evaluation,attempt){
  const owner=attempt?.ownershipHistory?.at(-1);
  const eligible=eligibleOwnersForAttempt(data,evaluation,attempt);
  if(!owner?.ownerUserId&&!owner?.ownerName)return "No owner assigned";
  // Role-owned stages (for example QA Lead Review) are held by a program role, not a named user.
  if(!owner.ownerUserId&&ROLES.includes(owner.ownerName))return eligible.length?null:`No active ${owner.ownerName} is assigned to this program`;
  const u=data.users.find(x=>(owner.ownerUserId&&x.id===owner.ownerUserId)||x.name===owner.ownerName);
  if(!u)return "Owner record missing";
  if(u.status!=="Active")return "Owner is inactive";
  if(!eligible.some(x=>x.id===u.id))return "Owner is no longer eligible for this program or stage";
  return null;
}
function notifyProgramDirectors(users, programName, message, entityId) {
  return users
    .filter(u => u.role === "Program Director" && u.status === "Active" && (u.programs || []).includes(programName))
    .map(u => makeNotification(u.id, message, entityId));
}
function formatNotificationTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function NotificationBell({ user, notifications = [], onMarkRead, onMarkAllRead, onViewAll }) {
  const [open, setOpen] = useState(false);
  const mine = notifications.filter(n => n.recipientUserId === user.id).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const unread = mine.filter(n => !n.read);
  return <div className="relative">
    <button type="button" onClick={() => setOpen(o => !o)} aria-label={`Notifications${unread.length ? `, ${unread.length} unread` : ""}`} className="relative grid h-9 w-9 place-items-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">
      <Bell size={18}/>
      {unread.length > 0 && <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#FF3B30] px-1 text-[10px] font-bold text-white">{unread.length > 9 ? "9+" : unread.length}</span>}
    </button>
    {open && <>
      <button type="button" className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-label="Close notifications"/>
      <div className={`absolute right-0 z-50 mt-2 w-80 overflow-hidden border border-slate-200 bg-white shadow-lg ${RADIUS.panel}`}>
        <div className="flex items-center justify-between border-b border-slate-100 p-3"><p className="text-sm font-bold text-slate-900">Notifications</p>{unread.length > 0 && <button type="button" className="text-xs font-semibold text-[#1B61C9] hover:underline" onClick={onMarkAllRead}>Mark all read</button>}</div>
        <div className="max-h-80 overflow-y-auto">
          {mine.slice(0, 6).map(n => <button type="button" key={n.id} onClick={() => onMarkRead(n.id)} className={`block w-full border-b border-slate-50 p-3 text-left text-sm transition hover:bg-slate-50 ${!n.read ? "bg-[#1B61C9]/5" : ""}`}>
            <div className="flex items-start gap-2"><span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${!n.read ? "bg-[#1B61C9]" : "bg-transparent"}`}/><div><p className={`text-slate-800 ${!n.read ? "font-semibold" : ""}`}>{n.message}</p><p className="mt-0.5 text-xs text-slate-400">{formatNotificationTime(n.timestamp)}</p></div></div>
          </button>)}
          {mine.length === 0 && <p className="p-6 text-center text-sm text-slate-400">No notifications yet.</p>}
        </div>
        <button type="button" className="block w-full border-t border-slate-100 p-2.5 text-center text-xs font-semibold text-[#1B61C9] hover:bg-slate-50" onClick={() => { onViewAll(); setOpen(false); }}>View all notifications</button>
      </div>
    </>}
  </div>;
}
function NotificationsPage({ user, notifications = [], onMarkRead, onMarkAllRead }) {
  const [filter, setFilter] = useState("all");
  const [selectedId, setSelectedId] = useState(null);
  const mine = notifications.filter(n => n.recipientUserId === user.id).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const filtered = filter === "unread" ? mine.filter(n => !n.read) : mine;
  const unreadCount = mine.filter(n => !n.read).length;
  const selected = mine.find(n => n.id === selectedId) || filtered[0] || null;

  const openNotification = n => {
    setSelectedId(n.id);
    if (!n.read) onMarkRead(n.id);
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>All roles</Badge><h2 className="mt-2 text-xl font-bold text-slate-900">Notifications</h2><p className="mt-1 text-sm text-slate-500">In-app alerts routed to you based on your role and program assignments.</p></div>
      {unreadCount > 0 && <Button variant="outline" size="sm" onClick={onMarkAllRead}><CheckCheck size={15}/> Mark all as read</Button>}
    </div>
    <div className="grid gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
      <div className="space-y-3">
        <div className="flex gap-2">
          <button type="button" onClick={() => setFilter("all")} className={`border px-3 py-1.5 text-sm font-semibold transition ${RADIUS.control} ${filter === "all" ? "border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>All ({mine.length})</button>
          <button type="button" onClick={() => setFilter("unread")} className={`border px-3 py-1.5 text-sm font-semibold transition ${RADIUS.control} ${filter === "unread" ? "border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>Unread ({unreadCount})</button>
        </div>
        <Card className={`${SURFACE} overflow-hidden`}><CardContent className="p-0">
          <div className="max-h-[70vh] overflow-y-auto lg:max-h-[calc(100vh-14rem)]">
            {filtered.map(n => <button type="button" key={n.id} onClick={() => openNotification(n)} className={`flex w-full items-start gap-3 border-b border-slate-100 p-3.5 text-left transition hover:bg-slate-50 ${selected?.id === n.id ? "bg-[#1B61C9]/10" : !n.read ? "bg-[#1B61C9]/5" : "bg-white"}`}>
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${!n.read ? "bg-[#1B61C9]" : "bg-slate-300"}`}/>
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm text-slate-800 ${!n.read ? "font-semibold" : ""}`}>{n.message}</p>
                <p className="mt-1 text-xs text-slate-400">{formatNotificationTime(n.timestamp)} {MIDDOT} {n.entityId}</p>
              </div>
            </button>)}
            {filtered.length === 0 && <div className="p-12 text-center text-slate-400"><Inbox className="mx-auto mb-3" size={32}/><p className="text-sm">{filter === "unread" ? "No unread notifications." : "No notifications yet."}</p></div>}
          </div>
        </CardContent></Card>
      </div>
      <div className="lg:sticky lg:top-20 lg:self-start">
        <Card className={`${SURFACE} min-h-[240px]`}><CardContent className="p-6">
          {!selected ? <div className="flex h-full min-h-[200px] flex-col items-center justify-center text-center text-slate-400">
            <Bell className="mb-3" size={32}/>
            <p className="text-sm">Select a notification from the list to view its details.</p>
          </div> : <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${!selected.read ? "bg-[#1B61C9]" : "bg-slate-300"}`}/><Badge variant="outline" className={!selected.read ? "border-[#1B61C9]/30 bg-[#1B61C9]/10 text-[#1B61C9]" : "border-slate-200 bg-slate-50 text-slate-500"}>{!selected.read ? "Unread" : "Read"}</Badge></div>
              {!selected.read && <Button size="sm" variant="outline" onClick={() => onMarkRead(selected.id)}>Mark read</Button>}
            </div>
            <p className="text-base font-semibold text-slate-900">{selected.message}</p>
            <div className={`border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-500 ${RADIUS.panel}`}>
              <p><strong className="text-slate-700">Received:</strong> {formatNotificationTime(selected.timestamp)}</p>
              <p className="mt-1"><strong className="text-slate-700">Related record:</strong> {selected.entityId}</p>
            </div>
          </div>}
        </CardContent></Card>
      </div>
    </div>
  </div>;
}

function ClassificationTrendChart({ evaluations, periodMode }) {
  const trend = buildClassificationTrend(evaluations, periodMode);
  const tiers = [
    { key: "critical", label: "Critical", color: "#FF3B30" },
    { key: "high", label: "High", color: "#FF9500" },
    { key: "medium", label: "Medium", color: "#FFCC00" },
    { key: "meets", label: "Meets Standard", color: "#34C759" },
  ];
  if (trend.length === 0) return <p className="text-sm text-slate-500">Not enough dated evaluation data yet to plot a trend.</p>;
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-4">
      {tiers.map(t => <div key={t.key} className="flex items-center gap-1.5 text-xs font-medium text-slate-600"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: t.color }}/>{t.label}</div>)}
    </div>
    <div className="flex items-end gap-3 overflow-x-auto pb-2">
      {trend.map(bucket => <div key={bucket.key} className="flex min-w-[52px] flex-col items-center gap-2">
        <div className="flex h-40 w-9 flex-col-reverse overflow-hidden rounded bg-slate-100">
          {tiers.map(t => {
            const count = bucket[t.key] || 0;
            const pct = bucket.total > 0 ? (count / bucket.total) * 100 : 0;
            if (pct === 0) return null;
            return <div key={t.key} style={{ height: `${pct}%`, backgroundColor: t.color }} title={`${t.label}: ${count} (${Math.round(pct)}%)`}/>;
          })}
        </div>
        <p className="whitespace-nowrap text-[11px] font-medium text-slate-500">{bucket.key}</p>
        <p className="text-[10px] text-slate-400">{bucket.total} evals</p>
      </div>)}
    </div>
  </div>;
}

const seedData = {
  users: [
    { id: 1, name: "Test QA Lead", email: "qa.lead@carenetwork.demo", role: "QA Lead", status: "Active", programs: ["Haven", "ARC"] },
    { id: 2, name: "Ayesha Khan", email: "qas@carenetwork.demo", role: "QAS", status: "Active", programs: ["Haven"] },
    { id: 3, name: "Daniel Cruz", email: "operations@carenetwork.demo", role: "Operational Personnel", status: "Active", programs: ["Haven"] },
    { id: 4, name: "Maria Santos", email: "ops.lead@carenetwork.demo", role: "Operational Lead", status: "Active", programs: ["Haven", "ARC"] },
    { id: 5, name: "Program Director", email: "director@carenetwork.demo", role: "Program Director", status: "Active", programs: ["Haven", "ARC"] },
    { id: 6, name: "Application Administrator", email: "admin@carenetwork.demo", role: "Administrator", status: "Active", programs: [] },
  ],
  careNavigators: [
    { id: 1, name: "Ersa Peroli", programs: ["Haven"], status: "Active" },
    { id: 2, name: "Adrie M. Griffith", programs: ["Haven"], status: "Active" },
    { id: 3, name: "Arjana Nuha", programs: ["ARC"], status: "Active" },
    { id: 4, name: "Chanda Kesler", programs: ["Haven", "ARC"], status: "Active" },
    { id: 5, name: "Gabrielle", programs: ["ARC"], status: "Inactive" },
  ],
  rubrics: [
    { code: "L1", name: "Professionalism", description: "", active: true },
    { code: "L2", name: "Active Listening and Empathy", description: "", active: true },
    { code: "L3", name: "Tone, Pacing and Health Literacy", description: "", active: true },
    { code: "L4", name: "Audio and Video Quality", description: "", active: true },
    { code: "L5", name: "Program Knowledge and Call Structure", description: "", active: true },
    { code: "L6", name: "Prescription Confirmation", description: "", active: true },
    { code: "L7", name: "Objection Handling", description: "", active: true },
    { code: "L8", name: "Risk Recognition and Escalation Handling", description: "", active: true },
    { code: "L9", name: "Medication Concerns Within Clinical Boundaries", description: "", active: true },
    { code: "L10", name: "Follow-Up Planning and Care Coordination", description: "", active: true },
  ],
  programs: [
    { id: 1, code: "HAVEN", name: "Haven", description: "Haven Medication Management Program", rubricCodes: ["L1","L2","L3","L4","L5","L6","L7","L8","L9","L10"], rubricWeights: { L1:7, L2:7, L3:7, L4:7, L5:13, L6:13, L7:13, L8:13, L9:13, L10:7 }, flagCodes: ["RF-04","RF-07","CF-03"], classificationThresholds: JSON.parse(JSON.stringify(DEFAULT_CLASSIFICATION_THRESHOLDS)), status: "Active" },
    { id: 2, code: "ARC", name: "ARC", description: "ARC Division", rubricCodes: ["L1","L2","L3","L4","L5","L6","L7","L8","L9","L10"], rubricWeights: { L1:7, L2:7, L3:7, L4:7, L5:13, L6:13, L7:13, L8:13, L9:13, L10:7 }, flagCodes: ["RF-04","RF-07","CF-03"], classificationThresholds: JSON.parse(JSON.stringify(DEFAULT_CLASSIFICATION_THRESHOLDS)), status: "Active" },
  ],
  reports: [
    { id: 1, name: "QA Performance Summary", audience: "QA Lead", description: "Live QA volume, scores and workflow status.", status: "Active" },
    { id: 2, name: "Program Director Overview", audience: "Program Director", description: "Executive quality and Care Navigator performance overview.", status: "Active" },
    { id: 3, name: "Operations Coaching Summary", audience: "Operational Lead", description: "Escalation, coaching and corrective-action summary.", status: "Active" },
  ],
  reportDefinitions: [],
  flags: [
    { id: 1, code: "RF-04", name: "Required confirmation incomplete", description: "Required confirmation incomplete", type: "Red Flag", severity: null, rubricCode: "None", programs: ["Haven", "ARC"], status: "Active" },
    { id: 2, code: "RF-07", name: "Escalation or follow-up gap", description: "Escalation or follow-up gap", type: "Red Flag", severity: null, rubricCode: "None", programs: ["Haven", "ARC"], status: "Active" },
    { id: 3, code: "CF-03", name: "Unauthorized medication instruction", description: "Unauthorized medication instruction", type: "Critical Failure", severity: null, rubricCode: "None", programs: ["Haven", "ARC"], status: "Active" },
  ],
  evaluations: [
    { id: "EV-1028", programCode: "HAVEN", programName: "Haven", cn: "Ersa Peroli", mrn: "MRN-88421", score: 94.2, status: "Submitted for QA Lead Review", owner: "QA Lead", qas: "Ayesha Khan", updated: "Sep 21, 2026" },
    { id: "EV-1027", programCode: "HAVEN", programName: "Haven", cn: "Chanda Kesler", mrn: "MRN-77410", score: 78.6, status: "Completed / Closed", owner: "QA Lead", qas: "Ayesha Khan", updated: "Sep 21, 2026" },
    { id: "EV-1026", programCode: "HAVEN", programName: "Haven", cn: "Adrie M. Griffith", mrn: "MRN-33108", score: 88.4, status: "Coaching Delivered by Ops", owner: "QA Lead", qas: "Ayesha Khan", updated: "Sep 21, 2026" },
  ],
  auditEvents: [
    { id: "AUD-1001", entityType: "Evaluation", entityId: "EV-1028", action: "Submitted for QA Lead Review", actor: "Ayesha Khan", role: "QAS", timestamp: "Sep 21, 2026 3:42 PM", details: "Evaluation submitted to QA Lead." },
  ],
  notifications: [],
  deletedRecords: [],
  recurrenceCases: [],
  settings: { timezone: DEFAULT_TIMEZONE },
  migrations: [],
  programSlaConfigs: [],
  breachCategories: [],
  slaConfigurationRequests: [],
  breachCategoryChangeSets: [],
  slaConfigurationHistory: [],
  unknownSlaCases: [],
  notificationLedger: [],
  scheduledActivations: [],
  sequences: { evaluation: { prefix: "EV", lastNumber: 1028, padding: 0 } },
};

function cloneSeed() {
  return JSON.parse(JSON.stringify(seedData));
}

function normalizeAppData(data) {
  const programs = (data.programs || []).map(program => ({
    ...program,
    classificationThresholds: Array.isArray(program.classificationThresholds) && program.classificationThresholds.length
      ? program.classificationThresholds
      : JSON.parse(JSON.stringify(DEFAULT_CLASSIFICATION_THRESHOLDS)),
  }));
  const evaluations = (data.evaluations || []).map(evaluation => {
    if (evaluation.scoreClassification || evaluation.status === "Open / Draft") return evaluation;
    const program = programs.find(p => p.code === evaluation.programCode || p.name === evaluation.programName);
    const thresholds = program?.classificationThresholds || DEFAULT_CLASSIFICATION_THRESHOLDS;
    return { ...evaluation, scoreClassification: classifyScore(thresholds, evaluation.score) };
  });
  const flags = (data.flags || []).map(flag => ({ ...flag, severity: flag.severity === undefined ? null : flag.severity }));
  const notifications = Array.isArray(data.notifications) ? data.notifications : [];
  const reportDefinitions = Array.isArray(data.reportDefinitions) ? data.reportDefinitions : [];
  const deletedRecords = Array.isArray(data.deletedRecords) ? data.deletedRecords : [];
  const recurrenceCases = Array.isArray(data.recurrenceCases) ? data.recurrenceCases : [];
  const settings = { timezone: data.settings?.timezone || DEFAULT_TIMEZONE };
  return ensureEvaluationSequence(processScheduledActivations(migrateV101Full(migrateToV101({ ...data, programs, evaluations, flags, notifications, reportDefinitions, deletedRecords, recurrenceCases, settings }))));
}

function loadAppData() {
  if (typeof window === "undefined") return normalizeAppData(cloneSeed());
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (!saved) return normalizeAppData(cloneSeed());
    const parsed = JSON.parse(saved);
    return normalizeAppData({
      users: Array.isArray(parsed.users)
        ? (() => {
            const seedUsers = cloneSeed().users;
            const withAdmin = parsed.users.some(user => user.role === "Administrator")
              ? parsed.users
              : [...parsed.users, seedUsers.find(user => user.role === "Administrator")];
            return withAdmin.map(user => {
              const hasPrograms = Array.isArray(user.programs) && user.programs.length > 0;
              const seedMatch = seedUsers.find(s => s.email === user.email);
              return {
                programs: hasPrograms ? user.programs : (seedMatch ? seedMatch.programs : (user.programs || [])),
                ...user,
                programs: hasPrograms ? user.programs : (seedMatch ? seedMatch.programs : (user.programs || []))
              };
            });
          })()
        : cloneSeed().users,
      careNavigators: Array.isArray(parsed.careNavigators) ? parsed.careNavigators : cloneSeed().careNavigators,
      programs: Array.isArray(parsed.programs) ? parsed.programs : cloneSeed().programs,
      rubrics: Array.isArray(parsed.rubrics) ? parsed.rubrics : cloneSeed().rubrics,
      reports: Array.isArray(parsed.reports) ? parsed.reports : cloneSeed().reports,
      reportDefinitions: Array.isArray(parsed.reportDefinitions) ? parsed.reportDefinitions : [],
      flags: Array.isArray(parsed.flags) ? parsed.flags : cloneSeed().flags,
      evaluations: Array.isArray(parsed.evaluations) ? parsed.evaluations : cloneSeed().evaluations,
      auditEvents: Array.isArray(parsed.auditEvents) ? parsed.auditEvents : cloneSeed().auditEvents,
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      deletedRecords: Array.isArray(parsed.deletedRecords) ? parsed.deletedRecords : [],
      recurrenceCases: Array.isArray(parsed.recurrenceCases) ? parsed.recurrenceCases : [],
      settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : { timezone: DEFAULT_TIMEZONE },
      migrations: Array.isArray(parsed.migrations) ? parsed.migrations : [],
      programSlaConfigs: Array.isArray(parsed.programSlaConfigs) ? parsed.programSlaConfigs : [],
      breachCategories: Array.isArray(parsed.breachCategories) ? parsed.breachCategories : [],
      slaConfigurationRequests: Array.isArray(parsed.slaConfigurationRequests) ? parsed.slaConfigurationRequests : [],
      breachCategoryChangeSets: Array.isArray(parsed.breachCategoryChangeSets) ? parsed.breachCategoryChangeSets : [],
      slaConfigurationHistory: Array.isArray(parsed.slaConfigurationHistory) ? parsed.slaConfigurationHistory : [],
      unknownSlaCases: Array.isArray(parsed.unknownSlaCases) ? parsed.unknownSlaCases : [],
      notificationLedger: Array.isArray(parsed.notificationLedger) ? parsed.notificationLedger : [],
      scheduledActivations: Array.isArray(parsed.scheduledActivations) ? parsed.scheduledActivations : [],
      sequences: parsed.sequences && typeof parsed.sequences === "object" ? parsed.sequences : undefined,
    });
  } catch {
    return normalizeAppData(cloneSeed());
  }
}

const navigation = {
  "QAS": [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["my-evaluations", "My Evaluations", ListChecks],
    ["new-evaluation", "New Evaluation", FilePlus2],
    ["recently-deleted", "Recently Deleted", RotateCcw],
    ["notifications", "Notifications", Bell],
  ],
  "QA Lead": [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["all-evaluations", "All Evaluations", ListChecks],
    ["qa-review", "QA Review Queue", ClipboardCheck],
    ["coaching-review", "Coaching Review", CheckCircle2],
    ["escalations", "Escalations", AlertTriangle],
    ["recurrence", "Flag Recurrence", Repeat2],
    ["reports", "Reports", BarChart3],
    ["sla-reports", "SLA Compliance", Clock3],
    ["sla-settings", "SLA Settings", Clock3],
    ["audit", "Audit History", History],
    ["notifications", "Notifications", Bell],
  ],
  "Administrator": [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["users", "User Management", UserRoundCog],
    ["all-evaluations", "All Evaluations", ListChecks],
    ["care-navigators", "Care Navigators", Users],
    ["programs", "Program Management", BriefcaseBusiness],
    ["report-management", "Reports Management", BarChart3],
    ["flags", "Flag Management", Flag],
    ["rubrics", "Rubrics", Scale],
    ["sla-settings", "SLA Governance", Clock3],
    ["breach-categories", "Breach Categories", ListFilter],
    ["unknown-sla", "Unknown SLA Queue", AlertCircle],
    ["sla-reports", "SLA Reports", BarChart3],
    ["audit", "Audit History", History],
    ["recently-deleted", "Recently Deleted", RotateCcw],
    ["notifications", "Notifications", Bell],
  ],
  "Operational Personnel": [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["my-escalations", "My Escalations", AlertTriangle],
    ["completed-actions", "Completed Actions", CheckCircle2],
    ["notifications", "Notifications", Bell],
  ],
  "Operational Lead": [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["oversight", "Escalation Oversight", Eye],
    ["corrective-actions", "Corrective Actions", BriefcaseBusiness],
    ["recurrence-cases", "Flag Recurrence", Repeat2],
    ["reports", "Reports", BarChart3],
    ["sla-reports", "SLA Compliance", Clock3],
    ["sla-settings", "SLA Settings", Clock3],
    ["notifications", "Notifications", Bell],
  ],
  "Program Director": [
    ["dashboard", "Executive Dashboard", LayoutDashboard],
    ["all-evaluations", "All Evaluations", ListChecks],
    ["performance", "Performance", Activity],
    ["reports", "Reports", BarChart3],
    ["sla-reports", "SLA Compliance", Clock3],
    ["sla-settings", "SLA Settings", Clock3],
    ["breach-categories", "Breach Categories", ListFilter],
    ["notifications", "Notifications", Bell],
  ],
};

function statusStyle(status = "") {
  if (status === "Active" || status.includes("Completed")) return "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]";
  if (status === "Inactive") return "border-slate-200 bg-slate-100 text-slate-600";
  if (status.includes("Operations") || status.includes("Coaching")) return "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]";
  if (status.includes("Submitted")) return "border-[#1B61C9]/30 bg-[#1B61C9]/10 text-[#1B61C9]";
  return "border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6]";
}

function scopeEvaluationsToUser(evaluations, user) {
  if (!user) return [];
  if (user.role === "Administrator") return evaluations;
  const myPrograms = user.programs || [];
  return evaluations.filter(e => myPrograms.includes(e.programName));
}
function SignIn({ onSignIn }) {
  const [email,setEmail]=useState("admin@test.local");
  const [password,setPassword]=useState("AdminTest2026!");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const signIn=async()=>{
    setBusy(true); setError("");
    try { const result=await apiLogin(email.trim().toLowerCase(),password); onSignIn(result.user); }
    catch(err){ setError(err.message||"Sign in failed."); } finally { setBusy(false); }
  };
  return <div className="min-h-screen bg-white p-4 text-slate-900 sm:p-6"><div className="mx-auto grid min-h-[calc(100vh-2rem)] w-full max-w-6xl items-center gap-10 lg:grid-cols-2"><div className="hidden lg:block"><Badge className={WORKSPACE_BADGE}>CARE NETWORK QA {MIDDOT} LOCAL TEST</Badge><h1 className="mt-6 text-4xl font-bold">Multi-user local test environment</h1><p className="mt-4 text-slate-500">Test authentication, role routing, shared data, escalation, coaching and audit history on your laptop.</p></div><Card className={SURFACE}><CardContent className="p-7"><div className="mb-6 flex items-center gap-3"><ShieldCheck/><div><h2 className="font-bold">Sign in</h2><p className="text-sm text-slate-500">CARE NETWORK QA {APP_VERSION}</p></div></div><Label>Test email</Label><Input className="mt-2" value={email} onChange={e=>setEmail(e.target.value)}/><Label className="mt-4 block">Password</Label><Input className="mt-2" type="password" value={password} onChange={e=>setPassword(e.target.value)} onKeyDown={e=>e.key==="Enter"&&signIn()}/>{error&&<p className="mt-2 text-sm text-[#D70015]">{error}</p>}<Button className="mt-4 w-full bg-[#181D26] text-white" disabled={busy} onClick={signIn}><LogIn size={16}/>{busy?"Signing in...":"Sign in"}</Button><p className="mt-4 text-xs text-slate-500">The Administrator test account is filled in for your first login.</p></CardContent></Card></div></div>;
}
function MetricCard({ label, value, icon: Icon, tone = "ink", delta, onClick, active = false, hint }) {
  const accents = { ink: "bg-slate-200", blue: "bg-[#1B61C9]", green: "bg-[#34C759]", amber: "bg-[#FF9500]", violet: "bg-[#5856D6]", red: "bg-[#FF3B30]" };
  const interactive = typeof onClick === "function";
  const inner = <Card className={`overflow-hidden border-0 ${RADIUS.card} border bg-white ${active ? "border-[#1B61C9] ring-2 ring-[#1B61C9]/25" : "border-slate-200"} ${interactive ? "transition hover:border-[#1B61C9]/60" : ""}`}>
    <div className={`h-1 w-full ${accents[tone] || accents.ink}`}/>
    <CardContent className="p-4">
      <div className="flex items-start justify-between">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
        {Icon && <Icon size={14} className="text-slate-300"/>}
      </div>
      <p className="mt-1 text-[32px] font-bold leading-none tracking-tight text-[#181D26]">{value}</p>
      {delta && <p className={`mt-1.5 text-xs font-medium ${delta.positive ? "text-[#1F8B3B]" : "text-[#D70015]"}`}>{delta.positive ? "\u25B2" : "\u25BC"} {delta.text}</p>}
      {interactive && <p className="mt-1.5 text-[11px] font-medium text-[#1B61C9]">{active ? "Filtering \u2713" : (hint || "View attempts")}</p>}
    </CardContent>
  </Card>;
  if (!interactive) return inner;
  return <button type="button" onClick={onClick} aria-pressed={active} aria-label={`${label}: ${value}. ${active ? "Currently filtering" : "Filter by this outcome"}`} className="block w-full text-left">{inner}</button>;
}

function ClassificationBreakdownBar({ evaluations = [] }) {
  const classified = evaluations.filter(e => e.scoreClassification);
  const tiers = [
    { key: "meets", label: "Meets Standard", color: "#34C759" },
    { key: "medium", label: "Medium", color: "#FFCC00" },
    { key: "high", label: "High", color: "#FF9500" },
    { key: "critical", label: "Critical", color: "#FF3B30" },
  ];
  const counts = tiers.map(t => ({ ...t, count: classified.filter(e => e.scoreClassification.key === t.key).length }));
  const total = classified.length;
  if (total === 0) return <p className="text-sm text-slate-500">No classified evaluations yet.</p>;
  return <div className="space-y-3">
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
      {counts.map(t => t.count > 0 && <div key={t.key} style={{ width: `${(t.count / total) * 100}%`, backgroundColor: t.color }} title={`${t.label}: ${t.count} (${Math.round((t.count / total) * 100)}%)`}/>)}
    </div>
    <div className="flex flex-wrap gap-4">
      {counts.map(t => <div key={t.key} className="flex items-center gap-1.5 text-xs font-medium text-slate-600"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: t.color }}/>{t.label} {MIDDOT} {t.count} ({total > 0 ? Math.round((t.count / total) * 100) : 0}%)</div>)}
    </div>
  </div>;
}

function CriticalDashboardCallout({ evaluations = [] }) {
  const critical = evaluations.filter(e => e.scoreClassification?.key === "critical" && e.status !== "Completed / Closed");
  if (critical.length === 0) return null;
  return <div className={`flex items-center gap-3 border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-4 ${RADIUS.panel}`}>
    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-[#FF3B30] text-white"><AlertTriangle size={18}/></div>
    <div>
      <p className="text-sm font-bold text-[#D70015]">{critical.length} Critical evaluation{critical.length === 1 ? "" : "s"} need{critical.length === 1 ? "s" : ""} attention</p>
      <p className="mt-0.5 text-xs text-[#D70015]/80">These evaluations are classified Critical and are still open. Review them as soon as possible.</p>
    </div>
  </div>;
}

function SlaOverdueCallout({ evaluations = [], timezone }) {
  const overdue = evaluations.filter(e => getSlaInfo(e, timezone)?.status === "Overdue");
  if (overdue.length === 0) return null;
  return <div className={`flex items-center gap-3 border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-4 ${RADIUS.panel}`}>
    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-[#FF3B30] text-white"><Clock3 size={18}/></div>
    <div>
      <p className="text-sm font-bold text-[#D70015]">{overdue.length} evaluation{overdue.length === 1 ? "" : "s"} {overdue.length === 1 ? "has" : "have"} an overdue SLA deadline</p>
      <p className="mt-0.5 text-xs text-[#D70015]/80">Review these as soon as possible {EMDASH} closing them will require a justification comment.</p>
    </div>
  </div>;
}

function NoProgramAssignedState({ title = "No program assigned" }) {
  return <Card className={`border-dashed border-[#FF9500]/40 bg-[#FF9500]/5 ${RADIUS.card}`}>
    <CardContent className="p-10 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-md bg-[#FF9500]/10 text-[#B85E00]"><AlertTriangle size={20}/></div>
      <h2 className="mt-3 text-lg font-bold text-[#8A5200]">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-[#8A5200]">
        No program has been assigned to your account. Please contact your Administrator to be assigned to a program before continuing.
      </p>
    </CardContent>
  </Card>;
}


function Dashboard({ user, data, timezone }) {
  const scoped = scopeEvaluationsToUser(data.evaluations, user);
  const submitted = scoped.filter(e=>e.status==="Submitted for QA Lead Review").length;
  const assigned = scoped.filter(e=>e.status==="Assigned to Operations").length;
  const coaching = scoped.filter(e=>e.status==="Coaching Delivered by Ops").length;
  const closed = scoped.filter(e=>e.status==="Completed / Closed").length;
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>{user.role} workspace</Badge><h2 className="mt-2 text-xl font-bold text-slate-900">Welcome, {user.name}</h2><p className="mt-1 text-sm text-slate-500">Your workspace is configured around your assigned role and responsibilities.{PROGRAM_SCOPED_ROLES.includes(user.role) ? ` Assigned programs: ${(user.programs||[]).length ? user.programs.join(", ") : "None"}.` : ""}</p></div>
    <CriticalDashboardCallout evaluations={scoped}/>
    <SlaOverdueCallout evaluations={scoped} timezone={timezone}/>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4"><MetricCard label="QA reviews" value={submitted} icon={ClipboardCheck} tone="blue"/><MetricCard label="Open escalations" value={assigned} icon={AlertTriangle} tone="amber"/><MetricCard label="Coaching reviews" value={coaching} icon={Clock3} tone="violet"/><MetricCard label="Completed" value={closed} icon={CheckCircle2} tone="green"/></div>
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Score Classification Breakdown</CardTitle></CardHeader><CardContent><ClassificationBreakdownBar evaluations={scoped}/></CardContent></Card>
  </div>;
}

function Placeholder({ title }) {
  return <Card className={`border-dashed border-slate-300 bg-white/80 ${RADIUS.card}`}><CardContent className="p-10 text-center"><div className="mx-auto grid h-12 w-12 place-items-center rounded-md bg-[#1B61C9]/10 text-[#1B61C9]"><ClipboardCheck size={20}/></div><h2 className="mt-3 text-lg font-bold">{title}</h2><p className="mt-1.5 text-sm text-slate-500">This module is reserved for the next implementation milestone.</p></CardContent></Card>;
}

function computeWeightedScore(programRubrics, results) {
  let applicable = 0, earned = 0, scoredCount = 0;
  programRubrics.forEach(r => {
    const res = results[r.code];
    if (!res || res.rating === "" || res.rating === undefined || res.rating === null) return;
    scoredCount++;
    if (res.rating === "NA") return;
    const weight = Number(r.weight) || 0;
    applicable += weight;
    earned += (Number(res.rating) / 5) * weight;
  });
  const score = applicable > 0 ? Math.round((earned / applicable) * 1000) / 10 : 0;
  return { score, scoredCount, applicable };
}
function NewEvaluationForm({ user, programs, rubrics, flags, careNavigators, existingDraft, onSave, onSubmit, onEncounterStart, onAllocateId, onCancel }) {
  const assignedProgramNames = user.programs || [];
  const activePrograms = programs.filter(p => (p.status || "Active") === "Active" && assignedProgramNames.includes(p.name));

  const [evaluationId, setEvaluationId] = useState(() => existingDraft?.id || null);
  useEffect(() => { if (!evaluationId && onAllocateId) setEvaluationId(onAllocateId()); }, []);
  const [programCode, setProgramCode] = useState(() => existingDraft?.programCode || (activePrograms.length === 1 ? activePrograms[0].code : ""));
  const [cnId, setCnId] = useState(() => existingDraft?.cnId || "");
  const [mrn, setMrn] = useState(() => existingDraft?.mrn || "");
  const [encounterType, setEncounterType] = useState(() => existingDraft?.encounterType || "");
  const [encounterDateTime, setEncounterDateTime] = useState(() => existingDraft?.encounterDateTime || "");
  const [encounterDateTimeFirstEnteredAtIso,setEncounterDateTimeFirstEnteredAtIso]=useState(()=>existingDraft?.encounterDateTimeFirstEnteredAtIso||null);
  const [sourceReference, setSourceReference] = useState(() => existingDraft?.sourceReference || "");
  const [overallComment, setOverallComment] = useState(() => existingDraft?.overallComment || "");
  const [selectedRedFlags, setSelectedRedFlags] = useState(() => (existingDraft?.redFlags || []).map(f => f.code));
  const [selectedCriticalFlags, setSelectedCriticalFlags] = useState(() => (existingDraft?.criticalFlags || []).map(f => f.code));
  const [results, setResults] = useState(() => {
    const initial = {};
    (existingDraft?.detail?.results || []).forEach(r => { initial[r.code] = { rating: r.rating, comment: r.comment || "", evidenceTimestamp: r.evidenceTimestamp || "", naJustification: r.naJustification || "" }; });
    return initial;
  });
  const [message, setMessage] = useState("");

  const selectedProgram = programs.find(p => p.code === programCode);
  const programRubrics = selectedProgram
    ? rubrics
        .filter(r => r.active && (selectedProgram.rubricCodes || []).includes(r.code))
        .map(r => ({ ...r, weight: (selectedProgram.rubricWeights || {})[r.code] ?? 0 }))
    : [];
  const programFlagDefs = selectedProgram ? flags.filter(f => (f.status || "Active") === "Active" && (selectedProgram.flagCodes || []).includes(f.code)) : [];
  const redFlagOptions = programFlagDefs.filter(f => f.type === "Red Flag");
  const criticalFlagOptions = programFlagDefs.filter(f => f.type === "Critical Failure");
  const programCNs = selectedProgram ? careNavigators.filter(c => c.status === "Active" && (c.programs || []).includes(selectedProgram.name)) : [];

  const { score, scoredCount } = computeWeightedScore(programRubrics, results);
  const liveClassification = selectedProgram ? classifyScore(selectedProgram.classificationThresholds, score) : null;

  const updateResult = (code, field, value) => {
    setResults(prev => ({ ...prev, [code]: { rating: "", comment: "", evidenceTimestamp: "", naJustification: "", ...prev[code], [field]: value } }));
  };

  const toggleFlag = (list, setList, code) => {
    setList(prev => prev.includes(code) ? prev.filter(c => c !== code) : [...prev, code]);
  };

  const buildPayload = status => {
    const cn = programCNs.find(c => c.id === cnId) || careNavigators.find(c => c.id === cnId);
    const detailResults = programRubrics.map(r => ({
      code: r.code,
      nameSnapshot: r.name,
      weightSnapshot: r.weight,
      rating: results[r.code]?.rating || "",
      comment: results[r.code]?.comment || "",
      evidenceTimestamp: results[r.code]?.evidenceTimestamp || "",
      naJustification: results[r.code]?.naJustification || "",
    }));
    const preserved=existingDraft?JSON.parse(JSON.stringify(existingDraft)):{};
    const encounterChanged=!!existingDraft&&(existingDraft.encounterDateTime||"")!==encounterDateTime;
    const cnChanged=!!existingDraft&&String(existingDraft.cnId||"")!==String(cn?.id||cnId||"");
    return {
      ...preserved,
      id: evaluationId,
      programCode: selectedProgram?.code || "",
      programName: selectedProgram?.name || "",
      cnId: cn?.id || cnId,
      cn: cn?.name || "",
      mrn,
      encounterType,
      encounterDateTime,
      encounterDateTimeFirstEnteredAtIso,
      sourceReference,
      qasId: user.id,
      qas: user.name,
      status,
      owner: status === "Open / Draft" || status === "Returned to QAS for Rework" ? user.name : "QA Lead",
      score,
      scoreClassification: status === "Open / Draft" ? null : classifyScore(selectedProgram?.classificationThresholds, score),
      overallComment,
      redFlags: redFlagOptions.filter(f => selectedRedFlags.includes(f.code)).map(f => ({ code: f.code, name: f.name, typeSnapshot: f.type, severitySnapshot: f.severity || null })),
      criticalFlags: criticalFlagOptions.filter(f => selectedCriticalFlags.includes(f.code)).map(f => ({ code: f.code, name: f.name, typeSnapshot: f.type, severitySnapshot: f.severity || null })),
      detail: { results: detailResults },
      slaAttempts:safeArray(preserved.slaAttempts),versions:safeArray(preserved.versions),reworkHistory:safeArray(preserved.reworkHistory),administrativeReopenings:safeArray(preserved.administrativeReopenings),coachingHistory:safeArray(preserved.coachingHistory),encounterCorrectionHistory:encounterChanged?[...safeArray(preserved.encounterCorrectionHistory),{from:preserved.encounterDateTime||null,to:encounterDateTime,actor:user.name,atIso:new Date().toISOString(),context:preserved.status==="Returned to QAS for Rework"?"QAS Rework":"Open / Draft"}]:safeArray(preserved.encounterCorrectionHistory),careNavigatorCorrectionHistory:cnChanged?[...safeArray(preserved.careNavigatorCorrectionHistory),{fromId:preserved.cnId||null,fromName:preserved.cn||null,toId:cn?.id||cnId,toName:cn?.name||"",actorUserId:user.id,actor:user.name,programCode:preserved.programCode||selectedProgram?.code,workflowContext:preserved.status==="Returned to QAS for Rework"?"QAS Rework":"Open / Draft",atIso:new Date().toISOString(),relatedVersionNumber:safeArray(preserved.versions).length+1}]:safeArray(preserved.careNavigatorCorrectionHistory),
      updated: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    };
  };

  const validateForSubmit = () => {
    if (!selectedProgram) return "Select a program before submitting.";
    if (!cnId) return "Select a Care Navigator.";
    if (!mrn.trim()) return "MRN is required.";
    if (!encounterType.trim()) return "Encounter type is required.";
    if (!encounterDateTime) return "Encounter date & time is required.";
    if (new Date(encounterDateTime) > new Date()) return "Encounter date & time cannot be in the future.";
    for (const r of programRubrics) {
      const res = results[r.code];
      if (!res || !res.rating) return `Rate "${r.code} ${MIDDOT} ${r.name}" before submitting.`;
      if (res.rating === "NA" && !res.naJustification.trim()) return `Provide an N/A justification for "${r.code} ${MIDDOT} ${r.name}".`;
      if ((res.rating === "1" || res.rating === "2") && (!res.comment.trim() || !res.evidenceTimestamp.trim())) return `"${r.code} ${MIDDOT} ${r.name}" requires evidence timestamp and comment for this rating.`;
    }
    return "";
  };

  const handleSaveDraft = () => {
    if (!evaluationId) return setMessage("Still reserving an Evaluation ID. Please try again.");
    if (!selectedProgram) return setMessage("Select a program before saving.");
    onSave(buildPayload("Open / Draft"));
  };

  const handleSubmit = () => {
    if (!evaluationId) return setMessage("Still reserving an Evaluation ID. Please try again.");
    const error = validateForSubmit();
    if (error) return setMessage(error);
    onSubmit(buildPayload("Submitted for QA Lead Review"));
  };

  if (activePrograms.length === 0) {
    return <NoProgramAssignedState title="No active program available"/>;
  }

  return <div className={SPACE.sectionGap}>
    <Breadcrumbs items={[{ label: "My Evaluations", onClick: onCancel }, { label: evaluationId || "New" }]}/>
    <div className="flex items-center justify-between">
      <div>
        <Badge className={WORKSPACE_BADGE}>New Evaluation</Badge>
        <h2 className="mt-2 text-xl font-bold">Evaluation {evaluationId || EMDASH}</h2>
      </div>
      <Button variant="outline" size="sm" onClick={onCancel}><ArrowLeft size={15}/> Back to My Evaluations</Button>
    </div>

    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Evaluation Header</CardTitle></CardHeader><CardContent className="grid gap-4 md:grid-cols-2">
      <div><Label>Evaluation ID</Label><Input className="mt-1.5 h-10 bg-slate-50" value={evaluationId || "Reserving..."} disabled/></div>
      <div><Label>Program</Label><Select value={programCode} disabled={existingDraft?.status === "Returned to QAS for Rework"} onValueChange={code => { setProgramCode(code); setCnId(""); setResults({}); setSelectedRedFlags([]); setSelectedCriticalFlags([]); }}><SelectTrigger className="mt-1.5 h-10"><SelectValue placeholder="Select program"/></SelectTrigger><SelectContent>{activePrograms.map(p => <SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select></div>
      <div><Label>Encounter type</Label><Input className="mt-1.5 h-10" value={encounterType} onChange={e=>setEncounterType(e.target.value)} placeholder="e.g. QV / Follow-up"/></div>
      <div><Label>Care Navigator</Label><Select value={cnId} onValueChange={setCnId} disabled={!selectedProgram}><SelectTrigger className="mt-1.5 h-10"><SelectValue placeholder={selectedProgram ? "Select Care Navigator" : "Select a program first"}/></SelectTrigger><SelectContent>{programCNs.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}{programCNs.length===0 && selectedProgram && <div className="p-2 text-xs text-slate-400">No active Care Navigators assigned to this program.</div>}</SelectContent></Select></div>
      <div><Label>MRN number</Label><Input className="mt-1.5 h-10" value={mrn} onChange={e=>setMrn(e.target.value)} placeholder="MRN-XXXXX"/></div>
      <div><Label>Encounter date & time</Label><Input type="datetime-local" className="mt-1.5 h-10" value={encounterDateTime} onChange={e=>{const v=e.target.value;setEncounterDateTime(v);if(v&&!encounterDateTimeFirstEnteredAtIso&&new Date(v)<=new Date()){const at=new Date().toISOString();setEncounterDateTimeFirstEnteredAtIso(at);onEncounterStart?.({...buildPayload(existingDraft?.status||"Open / Draft"),encounterDateTime:v,encounterDateTimeFirstEnteredAtIso:at});}}}/></div>
      <div className="md:col-span-2"><Label>Recording / source reference</Label><Input className="mt-1.5 h-10" value={sourceReference} onChange={e=>setSourceReference(e.target.value)} placeholder="Link or identifier for the audited encounter"/></div>
    </CardContent></Card>

    {!selectedProgram && <Card className={`border-dashed border-[#1B61C9]/30 bg-[#1B61C9]/5 ${RADIUS.card}`}><CardContent className="p-6 text-center text-sm text-[#1B61C9]">Select a program above to load its rubrics, flags and Care Navigators.</CardContent></Card>}

    {selectedProgram && <>
      <Card className={SURFACE_FLAT}><CardContent className="flex items-center justify-between p-4">
        <div><p className="text-xs font-medium uppercase tracking-wide text-slate-500">Live weighted score</p><div className="mt-1 flex items-center gap-3"><p className="text-2xl font-bold text-slate-900">{score}%</p>{liveClassification && <ClassificationBadge classification={liveClassification} size="lg"/>}</div></div>
        <p className="text-sm text-slate-500">{scoredCount} of {programRubrics.length} rubrics scored</p>
      </CardContent></Card>

      <div className="space-y-3">
        {programRubrics.map(r => {
          const res = results[r.code] || {};
          return <Card key={r.code} className={SURFACE}><CardContent className="p-4">
            <div className="flex items-center justify-between"><h3 className="text-base font-bold">{r.code} {MIDDOT} {r.name}</h3><Badge variant="outline">Weight: {r.weight}%</Badge></div>
            {r.description && <p className="mt-1 text-sm text-slate-500">{r.description}</p>}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {RATING_OPTIONS.map(opt => <button type="button" key={opt} onClick={() => updateResult(r.code, "rating", opt)} className={`border px-3.5 py-1.5 text-sm font-semibold transition ${RADIUS.control} ${res.rating===opt ? "border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]" : "border-slate-200 text-slate-600 hover:border-[#1B61C9]/40"}`}>{opt === "NA" ? "N/A" : opt}</button>)}
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div><Label>Evidence timestamp</Label><Input className="mt-1.5" value={res.evidenceTimestamp||""} onChange={e=>updateResult(r.code,"evidenceTimestamp",e.target.value)} placeholder="e.g. 04:12 - 04:38"/></div>
              <div><Label>{res.rating === "NA" ? "N/A justification" : "Evaluation comment"}</Label><Input className="mt-1.5" value={res.rating==="NA" ? (res.naJustification||"") : (res.comment||"")} onChange={e=>updateResult(r.code, res.rating==="NA" ? "naJustification" : "comment", e.target.value)} placeholder={res.rating==="NA" ? "Explain why this rubric does not apply" : "Objective evidence, gap and required action"}/></div>
            </div>
          </CardContent></Card>;
        })}
      </div>

      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Red Flags</CardTitle></CardHeader><CardContent><div className="flex flex-wrap gap-1.5">{redFlagOptions.map(f => <button type="button" key={f.code} onClick={()=>toggleFlag(selectedRedFlags,setSelectedRedFlags,f.code)} className={`border px-3 py-1.5 text-sm font-medium transition ${RADIUS.control} ${selectedRedFlags.includes(f.code)?"border-[#FF9500] bg-[#FF9500]/10 text-[#B85E00]":"border-slate-200 text-slate-600 hover:border-[#FF9500]/50"}`}>{selectedRedFlags.includes(f.code)?"\u2713 ":""}{f.code} {MIDDOT} {f.name}</button>)}{redFlagOptions.length===0 && <p className="text-sm text-slate-400">No Red Flags configured for this program.</p>}</div></CardContent></Card>

      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Critical Failure Flags</CardTitle></CardHeader><CardContent><div className="flex flex-wrap gap-1.5">{criticalFlagOptions.map(f => <button type="button" key={f.code} onClick={()=>toggleFlag(selectedCriticalFlags,setSelectedCriticalFlags,f.code)} className={`border px-3 py-1.5 text-sm font-medium transition ${RADIUS.control} ${selectedCriticalFlags.includes(f.code)?"border-[#5856D6] bg-[#5856D6]/10 text-[#5856D6]":"border-slate-200 text-slate-600 hover:border-[#5856D6]/50"}`}>{selectedCriticalFlags.includes(f.code)?"\u2713 ":""}{f.code} {MIDDOT} {f.name}</button>)}{criticalFlagOptions.length===0 && <p className="text-sm text-slate-400">No Critical Failures configured for this program.</p>}</div></CardContent></Card>

      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Overall Evaluation Comment</CardTitle></CardHeader><CardContent><Input value={overallComment} onChange={e=>setOverallComment(e.target.value)} placeholder="Summarize findings, strengths, gaps and coaching focus. Visible to Operations if escalated."/></CardContent></Card>
    </>}

    {message && <div role="alert" aria-live="assertive" className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}

    <div className="flex justify-end gap-2">
      <Button variant="outline" onClick={handleSaveDraft}><Save size={15}/> Save Draft</Button>
      <Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={handleSubmit}><SendHorizonal size={15}/> Submit for QA Lead Review</Button>
    </div>
  </div>;
}

function MyEvaluationsView({ evaluations, onOpen, onDelete }) {
  const [pendingDelete, setPendingDelete] = useState(null);
  const { pushToast } = useToast();
  const confirmDelete = () => { onDelete(pendingDelete); pushToast(`Draft ${pendingDelete.id} deleted.`, "success"); setPendingDelete(null); };
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>QAS workspace</Badge><h2 className="mt-2 text-xl font-bold">My Evaluations</h2><p className="mt-1 text-sm text-slate-500">Drafts and returned rework can be edited. Submitted evaluations are read-only.</p></div>
    <DataTable
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programName", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "score", label: "Score", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "status", label: "Status", sortable: true },
        { key: "updated", label: "Updated", sortable: true },
        { key: "actions", label: "Actions", className: "text-right" },
      ]}
      rows={evaluations}
      pageSize={8}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage='No evaluations yet. Select "New Evaluation" to begin.'
      renderRow={e => <tr key={e.id} className="cursor-pointer border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#1B61C9]/5" onClick={()=>onOpen(e)} tabIndex={0} onKeyDown={ev=>{if(ev.key==="Enter"||ev.key===" ") onOpen(e);}}>
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
        <td className="px-3 py-1.5">{e.programName || e.programCode || EMDASH}</td>
        <td className="px-3 py-1.5">{e.cn}</td>
        <td className="px-3 py-1.5">{e.score}%</td>
        <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
        <td className="px-3 py-1.5"><div className="flex flex-wrap gap-1"><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge>{e.status==="Open / Draft"&&!e.encounterDateTime&&<Badge variant="outline" className="border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]">SLA Start Missing</Badge>}</div></td>
        <td className="px-3 py-1.5">{e.updated}</td>
        <td className="px-3 py-1.5 text-right">{(e.status === "Open / Draft") && <Button size="sm" variant="outline" className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={ev=>{ev.stopPropagation(); setPendingDelete(e);}}><Trash2 size={14}/> Delete</Button>}</td>
      </tr>}
    />
    {pendingDelete && <Modal title="Delete draft evaluation?" onClose={() => setPendingDelete(null)}>
      <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDelete.id}</p><p className="mt-1">This removes the draft from My Evaluations. It can be restored from Recently Deleted within 7 days.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDelete}><Trash2 size={15}/> Delete draft</Button></div>
    </Modal>}
  </div>;
}

function EvaluationSummary({ record, compact = false, timezone = DEFAULT_TIMEZONE }) {
  const results = record.detail?.results || [];
  return <>
    <Card className={SURFACE}><CardContent className={`grid gap-4 p-5 ${compact ? "grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"}`}>
      <div><p className="text-xs uppercase text-slate-400">Program</p><p className="mt-1 font-semibold">{record.programName || record.programCode || EMDASH}</p></div>
      <div><p className="text-xs uppercase text-slate-400">Care Navigator</p><p className="mt-1 font-semibold">{record.cn}</p></div>
      <div><p className="text-xs uppercase text-slate-400">MRN</p><p className="mt-1 font-semibold">{record.mrn || EMDASH}</p></div>
      <div><p className="text-xs uppercase text-slate-400">Score</p><div className="mt-1 flex flex-wrap items-center gap-2"><p className="font-semibold">{record.score}%</p>{record.scoreClassification && <ClassificationBadge classification={record.scoreClassification}/>}</div></div>
      <div><p className="text-xs uppercase text-slate-400">QAS</p><p className="mt-1 font-semibold">{record.qas}</p></div>
      <div><p className="text-xs uppercase text-slate-400">Encounter</p><p className="mt-1 font-semibold">{record.encounterType || EMDASH}</p></div>
      <div><p className="text-xs uppercase text-slate-400">Date/Time</p><p className="mt-1 font-semibold">{record.encounterDateTime || EMDASH}</p></div>
     <div><p className="text-xs uppercase text-slate-400">Owner</p><p className="mt-1 font-semibold">{record.owner}</p></div>
      <div><p className="text-xs uppercase text-slate-400">SLA</p><div className="mt-1"><SlaBadge evaluation={record} timezone={timezone}/></div></div>
    </CardContent></Card>

    {results.length > 0 && <Card className={`${SURFACE} overflow-hidden`}><CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full text-[13px]"><thead className="border-b border-slate-200 bg-slate-50 text-slate-500"><tr className="text-left text-[11px] font-semibold uppercase tracking-wide"><th className="px-3 py-2">Rubric</th><th className="px-3 py-2">Weight</th><th className="px-3 py-2">Rating</th><th className="px-3 py-2">Evidence</th><th className="px-3 py-2">Comment</th></tr></thead><tbody>{results.map(r => <tr key={r.code} className="border-b border-slate-100 last:border-0"><td className="px-3 py-1.5 font-semibold">{r.code} {MIDDOT} {r.nameSnapshot}</td><td className="px-3 py-1.5">{r.weightSnapshot}%</td><td className="px-3 py-1.5">{r.rating === "NA" ? "N/A" : r.rating}</td><td className="px-3 py-1.5">{r.evidenceTimestamp || EMDASH}</td><td className="px-3 py-1.5">{r.rating === "NA" ? r.naJustification : r.comment}</td></tr>)}</tbody></table></div></CardContent></Card>}

    {(record.redFlags?.length > 0 || record.criticalFlags?.length > 0) && <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Flags</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2">{(record.redFlags||[]).map(f=><Badge key={f.code} className="bg-[#FF9500]/10 text-[#B85E00]">{f.code} {MIDDOT} {f.name}</Badge>)}{(record.criticalFlags||[]).map(f=><Badge key={f.code} className="bg-[#5856D6]/10 text-[#5856D6]">{f.code} {MIDDOT} {f.name}</Badge>)}</CardContent></Card>}

    {record.overallComment && <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Overall Evaluation Comment</CardTitle></CardHeader><CardContent className="text-sm text-slate-700">{record.overallComment}</CardContent></Card>}

    {record.reviewDecision && <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">QA Lead Decision</CardTitle></CardHeader><CardContent className="grid gap-4 p-1 sm:grid-cols-2">
      <div><p className="text-xs uppercase text-slate-400">Decision</p><p className="mt-1 font-semibold">{record.reviewDecision}</p></div>
      <div><p className="text-xs uppercase text-slate-400">Reviewed By</p><p className="mt-1 font-semibold">{record.reviewedBy || EMDASH}</p></div>
      {record.assignedTo && <div><p className="text-xs uppercase text-slate-400">Assigned To</p><p className="mt-1 font-semibold">{record.assignedTo}</p></div>}
      {record.reviewComments && <div className="sm:col-span-2"><p className="text-xs uppercase text-slate-400">Comments</p><p className="mt-1">{record.reviewComments}</p></div>}
    </CardContent></Card>}
  </>;
}

function AdminReopenPanel({evaluation,breachCategories=[],data,onReopen}){const [destination,setDestination]=useState("QA Lead Review"),[reason,setReason]=useState(""),[breach,setBreach]=useState({categoryId:"",categoryLabel:"",explanation:"",otherReason:""});const overdue=getSlaInfo(evaluation,getProgramSlaConfig(data,evaluation).timezone)?.status==="Overdue";if(!["Assigned to Operations","Coaching Delivered by Ops","Completed / Closed"].includes(evaluation.status))return null;return <Card className={SURFACE}><CardHeader><CardTitle className="text-base">Administrator Reopening</CardTitle></CardHeader><CardContent className="space-y-3"><Select value={destination} onValueChange={setDestination}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="QA Lead Review">QA Lead Review</SelectItem><SelectItem value="QAS Rework">QAS Rework</SelectItem></SelectContent></Select><Input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Mandatory reopening reason, at least 10 characters"/>{overdue&&<BreachCompletionFields evaluation={evaluation} categories={breachCategories} value={breach} onChange={setBreach}/>}<Button disabled={reason.trim().length<10||(overdue&&!!validateBreachDetails(breach))} onClick={()=>onReopen(evaluation,destination,reason,overdue?breach:null)}>Reopen evaluation</Button></CardContent></Card>}

function EncounterCorrectionPanel({evaluation,onCorrect}){const [value,setValue]=useState(evaluation.encounterDateTime||""),[reason,setReason]=useState("");return <Card className={SURFACE}><CardHeader><CardTitle className="text-base">QA Lead Encounter Date/Time Correction</CardTitle></CardHeader><CardContent className="space-y-3"><Input type="datetime-local" value={value} onChange={e=>setValue(e.target.value)}/><Input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Correction reason, at least 10 characters"/><Button disabled={!value||new Date(value)>new Date()||reason.trim().length<10} onClick={()=>onCorrect(evaluation,value,reason)}>Apply correction</Button></CardContent></Card>}

function ReassignmentPanel({evaluation,data,user,onReassign}){const a=activeSlaAttempt(evaluation),eligible=a?eligibleOwnersForAttempt(data,evaluation,a):[];const [ownerId,setOwnerId]=useState(""),[reason,setReason]=useState("");if(!a)return null;return <Card className={SURFACE}><CardHeader><CardTitle className="text-base">Active SLA Reassignment</CardTitle></CardHeader><CardContent className="space-y-3"><Select value={ownerId} onValueChange={setOwnerId}><SelectTrigger><SelectValue placeholder="Select eligible active owner"/></SelectTrigger><SelectContent>{eligible.map(u=><SelectItem key={u.id} value={String(u.id)}>{u.name} · {u.role}</SelectItem>)}</SelectContent></Select><Input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Reassignment reason, at least 10 characters"/><Button disabled={!ownerId||reason.trim().length<10} onClick={()=>onReassign(evaluation,eligible.find(u=>String(u.id)===ownerId),reason)}>Reassign without resetting deadline</Button></CardContent></Card>}

function ReadOnlyEvaluation({ record, timezone, onBack, parentLabel, user, breachCategories, data, onAdminReopen, onEncounterCorrect, onReassign }) {
  if (!record) return <Placeholder title="Evaluation not found"/>;
  return <div className={SPACE.sectionGap}>
    <Breadcrumbs items={[{ label: parentLabel || "Evaluations", onClick: onBack }, { label: record.id }]}/>
    <div className="flex items-center justify-between">
      <div><Badge variant="outline" className={statusStyle(record.status)}>{record.status}</Badge><h2 className="mt-2 text-xl font-bold">Evaluation {record.id}</h2></div>
      <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft size={15}/> Back</Button>
    </div>
    <EvaluationSummary record={record} timezone={timezone}/>
    <VersionComparison evaluation={record}/>
    {user?.role==="QA Lead"&&record.status!=="Open / Draft"&&<EncounterCorrectionPanel evaluation={record} onCorrect={onEncounterCorrect}/>}
    {["Administrator","QA Lead","Operational Lead"].includes(user?.role)&&<ReassignmentPanel evaluation={record} data={data} user={user} onReassign={onReassign}/>}
    {user?.role==="Administrator"&&<AdminReopenPanel evaluation={record} breachCategories={breachCategories} data={data} onReopen={onAdminReopen}/>}
  </div>;
}
function QAReviewQueue({ user, evaluations = [], programs = [], users = [], timezone, onOpen, onBulkAssign }) {
  const [programFilter, setProgramFilter] = useState("All");
  const [selected, setSelected] = useState(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkAssignee, setBulkAssignee] = useState("");
  const [bulkInstructions, setBulkInstructions] = useState("");
  const { pushToast } = useToast();

  const programName = code => programs.find(p => p.code === code)?.name || code || EMDASH;
  const myProgramCodes = programs.filter(p => (user.programs || []).includes(p.name)).map(p => p.code);
  const queue = evaluations.filter(e => e.status === "Submitted for QA Lead Review" && myProgramCodes.includes(e.programCode));
  const filtered = programFilter === "All" ? queue : queue.filter(e => e.programCode === programFilter);

  const selectedRows = filtered.filter(e => selected.has(e.id));
  const eligibleSelected = selectedRows.filter(e => !isHighOrCritical(e.scoreClassification) && getSlaInfo(e,timezone)?.status!=="Overdue");
  const excludedCount = selectedRows.length - eligibleSelected.length;
  const distinctPrograms = Array.from(new Set(eligibleSelected.map(e => e.programCode)));
  const singleProgramCode = distinctPrograms.length === 1 ? distinctPrograms[0] : null;
  const programMatch = singleProgramCode ? programs.find(p => p.code === singleProgramCode) : null;
  const opsForBulk = programMatch ? users.filter(u => u.role === "Operational Personnel" && u.status === "Active" && (u.programs || []).includes(programMatch.name)) : [];

  const bulkDisabledReason = eligibleSelected.length === 0
    ? "Select at least one Meets Standard/Medium/High-eligible evaluation (Critical excluded)."
    : distinctPrograms.length > 1
      ? "Select evaluations from a single program to bulk-assign."
      : null;

  const openBulk = () => { setBulkAssignee(""); setBulkInstructions(""); setBulkOpen(true); };
  const confirmBulk = () => {
    if (!bulkAssignee) return;
    onBulkAssign(eligibleSelected.map(e => e.id), bulkAssignee, bulkInstructions);
    pushToast(`${eligibleSelected.length} evaluation${eligibleSelected.length === 1 ? "" : "s"} assigned to ${bulkAssignee}.`, "success");
    setSelected(new Set());
    setBulkOpen(false);
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge>
        <h2 className="mt-2 text-xl font-bold">QA Review Queue</h2>
        <p className="mt-1 text-sm text-slate-500">Evaluations submitted by QAS, awaiting your review.</p>
      </div>
      {myProgramCodes.length > 1 && <Select value={programFilter} onValueChange={setProgramFilter}>
        <SelectTrigger className="h-10 w-full bg-white lg:w-56"><SelectValue/></SelectTrigger>
        <SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramCodes.map(code => <SelectItem key={code} value={code}>{programName(code)}</SelectItem>)}</SelectContent>
      </Select>}
    </div>
    <BulkActionBar
      count={selected.size}
      onClear={() => setSelected(new Set())}
      actions={[{
        key: "bulk-assign", label: `Assign to Operations${excludedCount ? ` (${excludedCount} excluded)` : ""}`, icon: SendHorizonal,
        variant: "default", className: "bg-[#FF9500] hover:bg-[#CC7A00] text-white border-0",
        disabledReason: bulkDisabledReason, onClick: openBulk,
      }]}
    />
    <DataTable
      selectable
      selectedIds={selected}
      onSelectionChange={setSelected}
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programCode", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "score", label: "Score", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "deadline", label: "Deadline" },
        { key: "updated", label: "Submitted", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={filtered}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage="No evaluations awaiting review for the selected program."
      renderRow={(e, { checkboxCell }) => {
        const isCritical = e.scoreClassification?.key === "critical";
        return <tr key={e.id} className={`border-b transition last:border-0 ${isCritical ? "border-l-[3px] border-l-[#FF3B30] border-slate-100 bg-[#FF3B30]/5 hover:bg-[#FF3B30]/10" : "border-slate-100 bg-white hover:bg-[#1B61C9]/5"}`}>
          {checkboxCell}
          <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
          <td className="px-3 py-1.5"><Badge variant="outline">{programName(e.programCode)}</Badge></td>
          <td className="px-3 py-1.5">{e.cn}</td>
          <td className="px-3 py-1.5">{e.score}%</td>
          <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
          <td className="px-3 py-1.5"><SlaBadge evaluation={e} timezone={timezone}/></td>
          <td className="px-3 py-1.5">{e.updated}</td>
          <td className="px-3 py-1.5 text-right">{isCritical ? <Button size="sm" className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={() => onOpen(e)}><AlertTriangle size={13}/> Review Now</Button> : <Button size="sm" onClick={() => onOpen(e)}>Review</Button>}</td>
        </tr>;
      }}
    />
    {bulkOpen && <Modal title="Bulk assign to Operations" onClose={() => setBulkOpen(false)}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">Assigning <strong>{eligibleSelected.length}</strong> evaluation{eligibleSelected.length === 1 ? "" : "s"} from <strong>{programMatch?.name}</strong> to Operations.{excludedCount > 0 && <span className="mt-1 block text-xs text-[#B85E00]">{excludedCount} High/Critical record{excludedCount === 1 ? "" : "s"} excluded {EMDASH} review those individually.</span>}</p>
        <div className={`max-h-32 overflow-y-auto border p-2 text-xs text-slate-500 ${RADIUS.control}`}>{eligibleSelected.map(e => <div key={e.id}>{e.id} {MIDDOT} {e.cn} {MIDDOT} {e.score}%</div>)}</div>
        <div>
          <Label>Operational Personnel</Label>
          <Select value={bulkAssignee} onValueChange={setBulkAssignee}>
            <SelectTrigger className="mt-1.5 h-10"><SelectValue placeholder={opsForBulk.length ? "Select Operational Personnel" : "No Operational Personnel for this program"}/></SelectTrigger>
            <SelectContent>{opsForBulk.map(p => <SelectItem key={p.id} value={p.name}>{p.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div><Label>Instructions for Operations</Label><Input className="mt-1.5" value={bulkInstructions} onChange={e => setBulkInstructions(e.target.value)} placeholder="Applied to all selected evaluations"/></div>
        <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setBulkOpen(false)}>Cancel</Button><Button className="bg-[#FF9500] hover:bg-[#CC7A00]" disabled={!bulkAssignee} onClick={confirmBulk}><SendHorizonal size={15}/> Confirm Assignment</Button></div>
      </div>
    </Modal>}
  </div>;
}

function BreachCompletionFields({evaluation,categories=[],value,onChange}){const options=categories.filter(c=>c.active!==false&&c.programCode===evaluation.programCode);return <div className={`space-y-3 border border-[#FF3B30]/30 bg-[#FF3B30]/5 p-3.5 ${RADIUS.panel}`}><p className="text-sm font-bold text-[#D70015]">Overdue SLA completion details</p><div><Label>Breach category</Label><Select value={value.categoryId||""} onValueChange={id=>{const c=options.find(x=>x.id===id);onChange({...value,categoryId:id,categoryLabel:c?.label||""});}}><SelectTrigger className="mt-1.5 bg-white"><SelectValue placeholder="Select a category"/></SelectTrigger><SelectContent>{options.map(c=><SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent></Select></div><div><Label>Late Completion Explanation</Label><Input className="mt-1.5 bg-white" value={value.explanation||""} onChange={e=>onChange({...value,explanation:e.target.value})} placeholder="Required, at least 10 characters"/></div>{value.categoryLabel==="Other"&&<div><Label>Other reason</Label><Input className="mt-1.5 bg-white" value={value.otherReason||""} onChange={e=>onChange({...value,otherReason:e.target.value})} placeholder="Required, at least 10 characters"/></div>}</div>;}function validateBreachDetails(v){if(!v?.categoryLabel)return "Select a breach category.";if(String(v.explanation||"").trim().length<10)return "Late Completion Explanation must contain at least 10 characters.";if(v.categoryLabel==="Other"&&String(v.otherReason||"").trim().length<10)return "Other reason must contain at least 10 characters.";return "";}
function QAReviewDetail({ evaluation, operationalPersonnel, timezone, breachCategories=[], onBack, onDecision }) {
  const [choice, setChoice] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [comments, setComments] = useState("");
  const [error, setError] = useState("");
  const [breach,setBreach]=useState({categoryId:"",categoryLabel:"",explanation:"",otherReason:""});

  if (!evaluation) return <Placeholder title="Evaluation not found"/>;

  const slaInfo = getSlaInfo(evaluation, timezone);
  const isOverdue = slaInfo?.status === "Overdue";
  const requiresClosingJustification = (choice === "Not Escalated" && isHighOrCritical(evaluation.scoreClassification)) || (choice === "Not Escalated" && isOverdue);

  const submit = () => {
    if (!choice) return setError("Select Not Escalated, Assign to Operations, or Return to QAS for Rework before continuing.");
    if (choice === "Return to QAS for Rework" && comments.trim().length < 10) return setError("Provide a return reason containing at least 10 characters.");
    if (choice === "Assigned to Operations" && !assignedTo) return setError("Select an Operational Personnel to assign this evaluation to.");
    if (requiresClosingJustification && !comments.trim()) {
      if (isOverdue && !isHighOrCritical(evaluation.scoreClassification)) return setError("A closing comment is required to justify closing this evaluation while its SLA deadline is overdue.");
      return setError(`A closing comment is required to justify "Not Escalated" for a ${evaluation.scoreClassification.label}-classified evaluation.`);
    }
    if(isOverdue){const b=validateBreachDetails(breach);if(b)return setError(b);}
    onDecision(evaluation.id, { choice, assignedTo, comments, breach:isOverdue?breach:null });
  };

  return <div className={SPACE.sectionGap}>
    <Breadcrumbs items={[{ label: "QA Review Queue", onClick: onBack }, { label: evaluation.id }]}/>
    <div className="flex items-center justify-between">
      <div><Badge variant="outline" className={statusStyle(evaluation.status)}>{evaluation.status}</Badge><h2 className="mt-2 text-xl font-bold">Review {evaluation.id}</h2></div>
      <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft size={15}/> Back to Queue</Button>
    </div>

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-5 lg:order-1">
        <Card className={`${SURFACE} ring-2 ring-[#1B61C9]/20 max-w-2xl`}><CardHeader className="pb-2"><CardTitle className="text-base">QA Lead Decision</CardTitle></CardHeader><CardContent className="space-y-4">
          {isHighOrCritical(evaluation.scoreClassification) && <div className={`flex items-center gap-3 border p-3.5 ${RADIUS.panel} ${evaluation.scoreClassification.key === "critical" ? "border-[#FF3B30]/30 bg-[#FF3B30]/10" : "border-[#FF9500]/30 bg-[#FF9500]/10"}`}>
            <AlertTriangle size={17} className={evaluation.scoreClassification.key === "critical" ? "text-[#D70015]" : "text-[#B85E00]"}/>
            <p className="text-sm">This evaluation is classified <ClassificationBadge classification={evaluation.scoreClassification}/> {EMDASH} if you choose <strong>Not Escalated</strong>, a closing comment justifying that decision will be required.</p>
          </div>}
       {isOverdue && <div className={`flex items-center gap-3 border p-3.5 ${RADIUS.panel} border-[#FF3B30]/30 bg-[#FF3B30]/10`}>
            <Clock3 size={17} className="text-[#D70015]"/>
            <p className="text-sm">This evaluation's SLA deadline ({slaInfo.stageLabel}) is <strong>overdue</strong> {EMDASH} closing it now will require a justification comment.</p>
          </div>}

          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" onClick={()=>{setChoice("Not Escalated"); setError("");}} className={`${RADIUS.panel} border p-4 text-left transition ${choice==="Not Escalated" ? "border-[#34C759] bg-[#34C759]/10 ring-2 ring-[#34C759]/20" : "border-slate-200 hover:border-[#34C759]/50"}`}>
              <div className="flex items-center gap-2 font-semibold text-[#1F8B3B]"><CheckCircle2 size={17}/> Not Escalated</div>
              <p className="mt-1 text-sm text-slate-500">Close this evaluation. No coaching escalation required.</p>
            </button>
            <button type="button" onClick={()=>{setChoice("Assigned to Operations"); setError("");}} className={`${RADIUS.panel} border p-4 text-left transition ${choice==="Assigned to Operations" ? "border-[#FF9500] bg-[#FF9500]/10 ring-2 ring-[#FF9500]/20" : "border-slate-200 hover:border-[#FF9500]/50"}`}>
              <div className="flex items-center gap-2 font-semibold text-[#B85E00]"><AlertTriangle size={17}/> Assign to Operations</div>
              <p className="mt-1 text-sm text-slate-500">Route this evaluation to Operational Personnel for coaching.</p>
            </button>
            <button type="button" onClick={()=>{setChoice("Return to QAS for Rework"); setError("");}} className={`${RADIUS.panel} border p-4 text-left transition sm:col-span-2 ${choice==="Return to QAS for Rework" ? "border-[#5856D6] bg-[#5856D6]/10 ring-2 ring-[#5856D6]/20" : "border-slate-200 hover:border-[#5856D6]/50"}`}>
              <div className="flex items-center gap-2 font-semibold text-[#5856D6]"><Repeat2 size={17}/> Return to QAS for Rework</div>
              <p className="mt-1 text-sm text-slate-500">Close this review attempt, preserve the submitted version, and return the evaluation to the original QAS on a new 9-business-hour attempt.</p>
            </button>
          </div>

          {choice === "Assigned to Operations" && <div>
            <Label>Operational Personnel</Label>
            <Select value={assignedTo} onValueChange={setAssignedTo}>
              <SelectTrigger className="mt-1.5 h-10"><SelectValue placeholder={operationalPersonnel.length ? "Select Operational Personnel" : "No Operational Personnel assigned to this program"}/></SelectTrigger>
              <SelectContent>{operationalPersonnel.map(p => <SelectItem key={p.id} value={p.name}>{p.name}</SelectItem>)}</SelectContent>
            </Select>
            {operationalPersonnel.length === 0 && <p className="mt-1.5 text-xs text-[#B85E00]">No active Operational Personnel are assigned to this evaluation's program yet.</p>}
          </div>}

          {isOverdue&&<BreachCompletionFields evaluation={evaluation} categories={breachCategories} value={breach} onChange={setBreach}/>}
          <div>
             <Label>{choice === "Assigned to Operations" ? "Instructions for Operations" : choice === "Return to QAS for Rework" ? "Return reason (required)" : requiresClosingJustification ? `Closing comment (required ${EMDASH} ${isOverdue && !isHighOrCritical(evaluation.scoreClassification) ? "overdue SLA" : evaluation.scoreClassification.label + " classification"})` : "Closing comments (optional)"}</Label>
            <Input className="mt-1.5" value={comments} onChange={e=>setComments(e.target.value)} placeholder={choice === "Assigned to Operations" ? "Describe the coaching focus or concern to address" : choice === "Return to QAS for Rework" ? "Describe exactly what the QAS must correct" : requiresClosingJustification ? "Explain why this evaluation is being closed despite its classification and/or overdue SLA" : "Optional notes for the record"}/>
          </div>

          {error && <div role="alert" aria-live="assertive" className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3 text-sm text-[#D70015] ${RADIUS.panel}`}>{error}</div>}

          <div className="flex justify-end">
            <Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={submit}><SendHorizonal size={15}/> Confirm Decision</Button>
          </div>
        </CardContent></Card>
      </div>
      <div className="space-y-5 lg:sticky lg:top-20 lg:order-2 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
        <EvaluationSummary record={evaluation} compact timezone={timezone}/>
      </div>
    </div>
  </div>;
}

function AllEvaluationsView({ user, evaluations = [], programs = [], timezone, onOpen }) {
  const [statusFilter, setStatusFilter] = useState("All");
  const [programFilter, setProgramFilter] = useState("All");
  const [selected, setSelected] = useState(new Set());
  const { pushToast } = useToast();
  const programName = code => programs.find(p => p.code === code)?.name || code || EMDASH;
  const statuses = ["All", "Open / Draft", "Submitted for QA Lead Review", "Returned to QAS for Rework", "Assigned to Operations", "Coaching Delivered by Ops", "Completed / Closed"];

  const myPrograms = (user.programs || []);
  const myProgramRecords = programs.filter(p => myPrograms.includes(p.name));
  const scoped = scopeEvaluationsToUser(evaluations, user);

  const filtered = scoped.filter(e =>
    (statusFilter === "All" || e.status === statusFilter) &&
    (programFilter === "All" || e.programCode === programFilter)
  );

  const exportSelected = async () => {
    const rows = filtered.filter(e => selected.has(e.id));
    if (rows.length === 0) return;
    const columns = [
      { key: "id", label: "Evaluation" }, { key: "programCode", label: "Program" }, { key: "cn", label: "Care Navigator" },
      { key: "qas", label: "QAS" }, { key: "score", label: "Score" }, { key: "status", label: "Status" }, { key: "updated", label: "Updated" },
    ];
    const csv = toCSV(rows, columns);
    const result = await exportCSVWithFallback(`evaluations-export-${Date.now()}.csv`, csv);
    if (!result.ok) { pushToast("Export failed — your browser blocked the download, new tab, and clipboard access.", "error"); return; }
    const label = result.method === "download" ? "downloaded" : result.method === "newtab" ? "opened in a new tab" : "copied to your clipboard";
    pushToast(`${rows.length} evaluation${rows.length === 1 ? "" : "s"} ${label}.`, "success");
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">All Evaluations</h2><p className="mt-1 text-sm text-slate-500">Every evaluation across your assigned program(s), regardless of current status.</p></div>
      <div className="grid w-full grid-cols-2 gap-2 lg:w-96">
        <Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{statuses.map(s => <SelectItem key={s} value={s}>{s === "All" ? "All statuses" : s}</SelectItem>)}</SelectContent></Select>
        <Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramRecords.map(p => <SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select>
      </div>
    </div>
    <BulkActionBar count={selected.size} onClear={() => setSelected(new Set())} actions={[
      { key: "export", label: "Export to CSV", icon: FileSpreadsheet, onClick: exportSelected },
    ]}/>
    <DataTable
      selectable
      selectedIds={selected}
      onSelectionChange={setSelected}
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programCode", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "qas", label: "QAS", sortable: true },
        { key: "score", label: "Score", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "deadline", label: "Deadline" },
        { key: "status", label: "Status", sortable: true },
        { key: "updated", label: "Updated", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={filtered}
      pageSize={10}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage="No evaluations match the selected filters."
      renderRow={(e, { checkboxCell }) => <tr key={e.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#1B61C9]/5">
        {checkboxCell}
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
        <td className="px-3 py-1.5"><Badge variant="outline">{programName(e.programCode)}</Badge></td>
        <td className="px-3 py-1.5">{e.cn || EMDASH}</td>
        <td className="px-3 py-1.5">{e.qas || EMDASH}</td>
        <td className="px-3 py-1.5">{e.score}%</td>
        <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
        <td className="px-3 py-1.5"><SlaBadge evaluation={e} timezone={timezone}/></td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge></td>
        <td className="px-3 py-1.5">{e.updated}</td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" onClick={() => onOpen(e)}>View</Button></td>
      </tr>}
    />
  </div>;
}

function VersionComparison({evaluation}){const versions=safeArray(evaluation.versions),[left,setLeft]=useState(versions[0]?.id||""),[right,setRight]=useState(versions.at(-1)?.id||"");if(versions.length<2)return null;const a=versions.find(v=>v.id===left),b=versions.find(v=>v.id===right),A=a?.snapshot||{},B=b?.snapshot||{};const scalarFields=[["programName","Program"],["cn","Care Navigator"],["mrn","MRN"],["encounterType","Encounter type"],["encounterDateTime","Encounter Date/Time"],["sourceReference","Source reference"],["score","Score"],["scoreClassification","Score classification"],["effectiveSeverity","Effective Severity"],["overallComment","Overall comment"]];const readScalar=(o,k)=>k==="scoreClassification"?(o?.scoreClassification?.label??EMDASH):(o?.[k]??EMDASH);const rubrics=new Map([...safeArray(A.detail?.results),...safeArray(B.detail?.results)].map(r=>[r.code,r.code]));const flagCodes=new Set([...safeArray(A.redFlags),...safeArray(A.criticalFlags),...safeArray(B.redFlags),...safeArray(B.criticalFlags)].map(f=>f.code));const cell=(v,changed)=><td className={`p-2 align-top ${changed?"bg-[#FFCC00]/10":""}`}>{v??EMDASH}</td>;return <Card className={SURFACE}><CardHeader><CardTitle className="text-base">Structured Version Comparison</CardTitle></CardHeader><CardContent className="space-y-4"><div className="grid grid-cols-2 gap-2"><Select value={left} onValueChange={setLeft}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{versions.map(v=><SelectItem key={v.id} value={v.id}>Version {v.versionNumber} · {v.actorName}</SelectItem>)}</SelectContent></Select><Select value={right} onValueChange={setRight}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{versions.map(v=><SelectItem key={v.id} value={v.id}>Version {v.versionNumber} · {v.actorName}</SelectItem>)}</SelectContent></Select></div><div className="grid gap-2 md:grid-cols-2"><div className="bg-slate-50 p-3 text-sm"><b>Version {a.versionNumber}</b><br/>{a.reason}<br/>{new Date(a.createdAtIso).toLocaleString()}</div><div className="bg-slate-50 p-3 text-sm"><b>Version {b.versionNumber}</b><br/>{b.reason}<br/>{new Date(b.createdAtIso).toLocaleString()}</div></div><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="bg-slate-50"><th className="p-2 text-left">Header field</th><th className="p-2 text-left">Version {a.versionNumber}</th><th className="p-2 text-left">Version {b.versionNumber}</th></tr></thead><tbody>{scalarFields.map(([f,lbl])=><tr key={f} className="border-t"><td className="p-2 font-semibold">{lbl}</td>{cell(String(readScalar(A,f)),false)}{cell(String(readScalar(B,f)),JSON.stringify(readScalar(A,f))!==JSON.stringify(readScalar(B,f)))}</tr>)}</tbody></table></div><h4 className="font-bold">Rubric Changes</h4><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="bg-slate-50"><th className="p-2">Rubric</th><th className="p-2">Version {a.versionNumber}</th><th className="p-2">Version {b.versionNumber}</th></tr></thead><tbody>{[...rubrics.keys()].map(code=>{const x=safeArray(A.detail?.results).find(r=>r.code===code),y=safeArray(B.detail?.results).find(r=>r.code===code);const fmt=r=>r?`Rating ${r.rating}; Evidence ${r.evidenceTimestamp||EMDASH}; ${r.rating==="NA"?r.naJustification:r.comment||EMDASH}`:EMDASH;return <tr key={code} className="border-t"><td className="p-2 font-semibold">{code}</td>{cell(fmt(x),false)}{cell(fmt(y),JSON.stringify(x)!==JSON.stringify(y))}</tr>})}</tbody></table></div><h4 className="font-bold">Flag and Severity Changes</h4><div className="space-y-1 text-sm">{[...flagCodes].map(code=>{const x=[...safeArray(A.redFlags),...safeArray(A.criticalFlags)].find(f=>f.code===code),y=[...safeArray(B.redFlags),...safeArray(B.criticalFlags)].find(f=>f.code===code);return <div className={`p-2 ${JSON.stringify(x)!==JSON.stringify(y)?"bg-[#FFCC00]/10":"bg-slate-50"}`} key={code}><b>{code}</b>: {x?`${x.typeSnapshot} / ${x.severitySnapshot||"Unassigned"}`:"Not present"} → {y?`${y.typeSnapshot} / ${y.severitySnapshot||"Unassigned"}`:"Not present"}</div>})}</div><h4 className="font-bold">Related SLA Attempts</h4><div className="grid gap-2 md:grid-cols-2">{[A,B].map((v,i)=><div key={i} className="space-y-1">{safeArray(v.slaAttempts).map(at=><div key={at.id} className="bg-slate-50 p-2 text-xs">{at.stageType.replaceAll("_"," ")} #{at.attemptNumber} · {at.outcome}<br/>{at.startedAtIso} → {at.completedAtIso||"Active"}</div>)}</div>)}</div></CardContent></Card>}

function SlaComplianceView({user,data,onAudit}) {
  const reportTimezone=(safeArray(data.programSlaConfigs)[0]||{}).timezone||data.settings?.timezone||DEFAULT_TIMEZONE;
  const [selectedAttempt,setSelectedAttempt]=useState(null);
  const [stage,setStage]=useState("All"),[outcome,setOutcome]=useState("All"),[program,setProgram]=useState("All"),[period,setPeriod]=useState("currentMonth");
  const [from,setFrom]=useState(()=>periodRangeKeys("currentMonth",reportTimezone)[0]||"");
  const [to,setTo]=useState(()=>periodRangeKeys("currentMonth",reportTimezone)[1]||"");
  const applyPeriod=v=>{setPeriod(v);const [x,y]=periodRangeKeys(v,reportTimezone);if(x){setFrom(x);setTo(y);}};
  const setDates=(which,value)=>{setPeriod("custom");which==="from"?setFrom(value):setTo(value);};
  const toggleOutcome=key=>{setOutcome(prev=>prev===key?"All":key);};

  const allowed=user.role==="QA Lead"?[SLA_STAGE_TYPES.QA_LEAD_REVIEW,SLA_STAGE_TYPES.QA_LEAD_VERIFICATION,SLA_STAGE_TYPES.QAS_REWORK]:user.role==="Operational Lead"?[SLA_STAGE_TYPES.OPS_COACHING]:Object.values(SLA_STAGE_TYPES);
  const scoped=scopeEvaluationsToUser(data.evaluations||[],user);
  const inProgram=e=>program==="All"||e.programCode===program;
  const attempts=scoped.flatMap(e=>safeArray(e.slaAttempts).map(a=>({...a,evaluationId:e.id,evaluation:e,liveOutcome:slaAttemptOutcome(a),reportState:a.completedAtIso?"Finalized":"Provisional / Active"}))).filter(a=>allowed.includes(a.stageType));
  const inWindow=a=>{const tz=a.timezoneSnapshot||getProgramSlaConfig(data,a.evaluation).timezone;const key=zonedDateKey(a.completedAtIso||a.startedAtIso,tz);if(!key)return true;return dateKeyInRange(key,from,to);};
  const scopeFiltered=attempts.filter(a=>(stage==="All"||a.stageType===stage)&&(program==="All"||a.programCode===program)&&inWindow(a));
  const rows=scopeFiltered.filter(a=>outcome==="All"||a.liveOutcome===outcome);
  const counts=Object.fromEntries(Object.values(SLA_OUTCOMES).map(o=>[o,scopeFiltered.filter(a=>a.liveOutcome===o).length]));
  const finalized=scopeFiltered.filter(a=>a.completedAtIso&&[SLA_OUTCOMES.COMPLIANT,SLA_OUTCOMES.NONCOMPLIANT].includes(a.liveOutcome));
  const compliant=finalized.filter(a=>a.liveOutcome===SLA_OUTCOMES.COMPLIANT).length;
  const rate=finalized.length?Math.round(compliant/finalized.length*1000)/10:null;
  const distinct=new Set(scopeFiltered.map(a=>a.evaluationId)).size,repeated=scopeFiltered.filter(a=>a.attemptNumber>1).length;
  const provisional=scopeFiltered.filter(a=>!a.completedAtIso).length;

  const tts=scoped.filter(inProgram).map(e=>e.timeToSubmitSnapshot?.businessHours??e.timeToSubmitBusinessHours).filter(v=>Number.isFinite(Number(v))).map(Number);
  const avgTts=tts.length?tts.reduce((x,y)=>x+y,0)/tts.length:null;
  const drafts=scoped.filter(e=>e.status==="Open / Draft"&&inProgram(e));
  const draftAttempt=e=>safeArray(e.slaAttempts).find(a=>a.stageType===SLA_STAGE_TYPES.QAS_SUBMISSION&&!a.completedAtIso);
  const overdueDrafts=drafts.filter(e=>{const a=draftAttempt(e);return a&&slaAttemptOutcome(a)===SLA_OUTCOMES.NONCOMPLIANT;}).length;
  const submittedCount=scoped.filter(e=>e.submittedAtIso&&inProgram(e)).length;
  const draftElapsed=drafts.map(e=>({id:e.id,cn:e.cn,program:e.programCode,elapsed:attemptElapsedBusinessHours(draftAttempt(e)),overdue:(()=>{const a=draftAttempt(e);return a?attemptOverdueBusinessHours(a):null;})(),missing:!draftAttempt(e)})).sort((x,y)=>(y.elapsed||0)-(x.elapsed||0));

  const attemptDuration=a=>attemptElapsedBusinessHours(a);
  const exportRows=async()=>{
    const flat=rows.map(a=>({...a,
      ownershipPeriods:safeArray(a.ownershipHistory).map(o=>`${o.ownerName||"Unassigned"} [${o.assignedAtIso||EMDASH} to ${o.releasedAtIso||"active"}]`).join(" | "),
      currentOwner:a.ownershipHistory?.at(-1)?.ownerName||EMDASH,
      durationDecimalHours:(()=>{const v=attemptDuration(a);return Number.isFinite(Number(v))?Math.round(Number(v)*100)/100:"";})(),
      durationReadable:formatBusinessDuration(attemptDuration(a)),
      overdueReadable:(()=>{const v=attemptOverdueBusinessHours(a);return v!==null&&v>0?formatBusinessDuration(v):"";})(),
      correctionCount:safeArray(a.correctionHistory).length,
      correctionDetail:safeArray(a.correctionHistory).map(c=>`${c.atIso||""} ${c.actor||""}: ${c.reason||""}`).join(" | "),
      migrationClassification:a.migrationBaselined?"Migration baselined":(a.reconstructedFromMigrationSettings?"Reconstructed from migration settings":"Native"),
      evaluationVersion:safeArray(a.evaluation?.versions).length,
    }));
    const cols=[{key:"id",label:"Attempt ID"},{key:"evaluationId",label:"Evaluation"},{key:"evaluationVersion",label:"Evaluation Version"},{key:"programCode",label:"Program"},{key:"stageType",label:"Stage"},{key:"attemptNumber",label:"Attempt"},{key:"startedAtIso",label:"Start"},{key:"deadlineIso",label:"Deadline"},{key:"completedAtIso",label:"Completion"},{key:"allowanceBusinessHours",label:"Allowance (business hours)"},{key:"durationDecimalHours",label:"Duration (decimal business hours)"},{key:"durationReadable",label:"Duration (readable)"},{key:"overdueReadable",label:"Overdue By"},{key:"liveOutcome",label:"Outcome"},{key:"reportState",label:"Reporting State"},{key:"effectiveSeveritySnapshot",label:"Effective Severity"},{key:"timezoneSnapshot",label:"Timezone Snapshot"},{key:"currentOwner",label:"Current Owner"},{key:"ownershipPeriods",label:"Ownership Periods"},{key:"breachCategoryLabelSnapshot",label:"Breach Category"},{key:"lateCompletionExplanation",label:"Late Completion Explanation"},{key:"otherBreachReason",label:"Other Reason"},{key:"correctionCount",label:"Corrections"},{key:"correctionDetail",label:"Correction Detail"},{key:"migrationClassification",label:"Migration Classification"}];
    const r=await exportCSVWithFallback(`sla-attempts-${Date.now()}.csv`,toCSV(flat,cols));
    if(r.ok)onAudit({entityType:"SLA Export",entityId:makeV101Id("EXP"),action:"SLA CSV Exported",details:`${flat.length} rows; program ${program}; stage ${stage}; outcome ${outcome}; period ${period}; ${from||"any"} to ${to||"any"}.`});
  };

  const detailRows=selectedAttempt?[["Evaluation",selectedAttempt.evaluationId],["Program",selectedAttempt.programCode],["Stage",selectedAttempt.stageType.replaceAll("_"," ")],["Attempt",selectedAttempt.attemptNumber],["Start",selectedAttempt.startedAtIso||EMDASH],["Deadline",selectedAttempt.deadlineIso||EMDASH],["Completion",selectedAttempt.completedAtIso||"Active"],["Allowance",`${selectedAttempt.allowanceBusinessHours} business hours`],["Duration",formatBusinessDuration(attemptDuration(selectedAttempt))],["Overdue by",(()=>{const v=attemptOverdueBusinessHours(selectedAttempt);return v!==null&&v>0?formatBusinessDuration(v):EMDASH;})()],["Outcome",selectedAttempt.liveOutcome],["Reporting state",selectedAttempt.reportState],["Severity snapshot",selectedAttempt.effectiveSeveritySnapshot||EMDASH],["Business window",`${selectedAttempt.businessStartSnapshot||"09:00"} to ${selectedAttempt.businessEndSnapshot||"18:00"} (${selectedAttempt.timezoneSnapshot||EMDASH})`],["Breach category",selectedAttempt.breachCategoryLabelSnapshot||EMDASH],["Late explanation",selectedAttempt.lateCompletionExplanation||EMDASH],["Other reason",selectedAttempt.otherBreachReason||EMDASH],["Migration classification",selectedAttempt.migrationBaselined?"Migration baselined":(selectedAttempt.reconstructedFromMigrationSettings?"Reconstructed from migration settings":"Native")]]:[];

  return <div className={SPACE.sectionGap}>
    <div className="flex justify-between"><div><Badge className={WORKSPACE_BADGE}>Attempt-based reporting</Badge><h2 className="mt-2 text-xl font-bold">SLA Compliance</h2><p className="mt-1 text-sm text-slate-500">Attempts are attributed to the reporting period using each attempt{"'"}s own program timezone.</p></div>{!["QAS","Operational Personnel"].includes(user.role)&&<Button variant="outline" onClick={exportRows}><FileSpreadsheet size={15}/> Export CSV</Button>}</div>

    <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
      <MetricCard label="Attempts" value={scopeFiltered.length}/>
      <MetricCard label="Distinct evaluations" value={distinct}/>
      <MetricCard label="Repeated attempts" value={repeated}/>
      <MetricCard label="Compliant" value={counts.Compliant||0} tone="green" onClick={()=>toggleOutcome(SLA_OUTCOMES.COMPLIANT)} active={outcome===SLA_OUTCOMES.COMPLIANT}/>
      <MetricCard label="Noncompliant" value={counts.Noncompliant||0} tone="red" onClick={()=>toggleOutcome(SLA_OUTCOMES.NONCOMPLIANT)} active={outcome===SLA_OUTCOMES.NONCOMPLIANT}/>
      <MetricCard label="Compliance rate" value={rate===null?EMDASH:`${rate}%`} tone="blue"/>
    </div>

    <div className="grid gap-2 md:grid-cols-6">
      <Select value={period} onValueChange={applyPeriod}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="currentMonth">Current month</SelectItem><SelectItem value="previousMonth">Previous month</SelectItem><SelectItem value="currentQuarter">Current quarter</SelectItem><SelectItem value="previousQuarter">Previous quarter</SelectItem><SelectItem value="currentYear">Current year</SelectItem><SelectItem value="custom">Custom</SelectItem></SelectContent></Select>
      <Select value={program} onValueChange={setProgram}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All programs</SelectItem>{data.programs.filter(p=>user.role==="Administrator"||user.programs?.includes(p.name)).map(p=><SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select>
      <Select value={stage} onValueChange={setStage}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All stages</SelectItem>{allowed.map(x=><SelectItem key={x} value={x}>{x.replaceAll("_"," ")}</SelectItem>)}</SelectContent></Select>
      <Select value={outcome} onValueChange={setOutcome}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All outcomes</SelectItem>{Object.values(SLA_OUTCOMES).map(x=><SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent></Select>
      <Input type="date" value={from} onChange={e=>setDates("from",e.target.value)}/>
      <Input type="date" value={to} onChange={e=>setDates("to",e.target.value)}/>
    </div>

    <div className="grid gap-3 md:grid-cols-4">
      <MetricCard label="Pending" value={counts.Pending||0} onClick={()=>toggleOutcome(SLA_OUTCOMES.PENDING)} active={outcome===SLA_OUTCOMES.PENDING}/>
      <MetricCard label="Unknown" value={counts.Unknown||0} onClick={()=>toggleOutcome(SLA_OUTCOMES.UNKNOWN)} active={outcome===SLA_OUTCOMES.UNKNOWN}/>
      <MetricCard label="Not Applicable" value={counts["Not Applicable"]||0} onClick={()=>toggleOutcome(SLA_OUTCOMES.NOT_APPLICABLE)} active={outcome===SLA_OUTCOMES.NOT_APPLICABLE}/>
      <MetricCard label="Provisional / Active" value={provisional}/>
    </div>
    {(counts.Unknown||0)>0&&<p className="text-xs text-slate-500">Unknown attempts cannot be attributed to a reporting period and are shown regardless of the selected date range, so this count reconciles with the Unknown SLA Queue.</p>}

    <div className="grid gap-3 md:grid-cols-4">
      <MetricCard label="Open drafts" value={drafts.length} tone="amber"/>
      <MetricCard label="Overdue drafts" value={overdueDrafts} tone="red"/>
      <MetricCard label="Submitted count" value={submittedCount} tone="blue"/>
      <MetricCard label="Average Time-to-Submit" value={formatBusinessDuration(avgTts)} tone="violet"/>
    </div>

    <DataTable columns={[{key:"evaluationId",label:"Evaluation"},{key:"stageType",label:"Stage"},{key:"attemptNumber",label:"Attempt"},{key:"deadlineIso",label:"Deadline"},{key:"durationLabel",label:"Duration"},{key:"liveOutcome",label:"Outcome"},{key:"reportState",label:"State"},{key:"owner",label:"Owner"}]} rows={rows.map(a=>({...a,owner:a.ownershipHistory?.at(-1)?.ownerName||EMDASH,durationLabel:formatAttemptDuration(a)}))} rowKey={r=>r.id} pageSize={12} emptyMessage="No SLA attempts match the selected filters." renderRow={r=><tr key={r.id} className="cursor-pointer border-b hover:bg-slate-50" onClick={()=>setSelectedAttempt(r)}><td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{r.evaluationId}</td><td className="px-3 py-1.5">{r.stageType.replaceAll("_"," ")}</td><td className="px-3 py-1.5">{r.attemptNumber}</td><td className="px-3 py-1.5">{r.deadlineIso?new Date(r.deadlineIso).toLocaleString():EMDASH}</td><td className="px-3 py-1.5">{r.durationLabel}</td><td className="px-3 py-1.5"><Badge variant="outline">{r.liveOutcome}</Badge></td><td className="px-3 py-1.5">{r.reportState}</td><td className="px-3 py-1.5">{r.owner}</td></tr>}/>

    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Open drafts {MIDDOT} Elapsed Time to Date</CardTitle></CardHeader><CardContent className="p-0">
      <DataTable columns={[{key:"id",label:"Evaluation"},{key:"program",label:"Program"},{key:"cn",label:"Care Navigator"},{key:"elapsedLabel",label:"Elapsed Time to Date"},{key:"stateLabel",label:"State"}]} rows={draftElapsed.map(d=>({...d,elapsedLabel:d.missing?EMDASH:formatBusinessDuration(d.elapsed),stateLabel:d.missing?"SLA Start Missing":(d.overdue!==null&&d.overdue>0?`Overdue by ${formatBusinessDuration(d.overdue)}`:"On track")}))} rowKey={r=>r.id} pageSize={8} emptyMessage="No open drafts for the selected program." renderRow={r=><tr key={r.id} className="border-b"><td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{r.id}</td><td className="px-3 py-1.5">{r.program||EMDASH}</td><td className="px-3 py-1.5">{r.cn||EMDASH}</td><td className="px-3 py-1.5">{r.elapsedLabel}</td><td className="px-3 py-1.5">{r.stateLabel==="On track"?<Badge variant="outline" className="border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]">On track</Badge>:<Badge variant="outline" className="border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]">{r.stateLabel}</Badge>}</td></tr>}/>
      <p className="px-3 py-2 text-xs text-slate-500">Open drafts show elapsed business time but are excluded from the completed Average Time-to-Submit.</p>
    </CardContent></Card>

    {selectedAttempt&&<Modal title={`SLA Attempt ${selectedAttempt.id}`} onClose={()=>setSelectedAttempt(null)} widthClass="max-w-2xl">
      <div className="grid gap-3 text-sm sm:grid-cols-2">{detailRows.map(([k,v])=><div key={k} className={`bg-slate-50 p-3 ${RADIUS.panel}`}><b>{k}</b><br/>{v}</div>)}</div>
      <h4 className="mt-4 font-bold">Ownership periods</h4>
      {safeArray(selectedAttempt.ownershipHistory).length===0&&<p className="mt-1 text-sm text-slate-500">No ownership history recorded.</p>}
      {safeArray(selectedAttempt.ownershipHistory).map(x=><div key={x.id} className={`mt-2 bg-slate-50 p-2 text-sm ${RADIUS.panel}`}>{x.ownerName||"Unassigned"}: {x.assignedAtIso||EMDASH} {ENDASH} {x.releasedAtIso||"Active"}{x.alreadyOverdueAtAssignment?" (already overdue at assignment)":""}{x.reason?` ${MIDDOT} ${x.reason}`:""}</div>)}
      <h4 className="mt-4 font-bold">Corrections</h4>
      {safeArray(selectedAttempt.correctionHistory).length===0&&<p className="mt-1 text-sm text-slate-500">No corrections recorded.</p>}
      {safeArray(selectedAttempt.correctionHistory).map((x,i)=><div key={i} className={`mt-2 bg-slate-50 p-2 text-sm ${RADIUS.panel}`}><b>{x.actor||"System"}</b> {MIDDOT} {x.atIso||EMDASH}<br/>{x.reason||EMDASH}{x.priorDeadlineIso?<><br/><span className="text-xs text-slate-500">Deadline {x.priorDeadlineIso} {ENDASH} {x.recalculatedDeadlineIso}</span></>:null}</div>)}
    </Modal>}
  </div>;
}

function UnknownSlaCorrectionModal({attempt,data,onCancel,onConfirm}){
  const cfg=attemptConfigSnapshot(attempt,getProgramSlaConfig(data,attempt.evaluation||{}).timezone);
  const [startLocal,setStartLocal]=useState("");
  const [timezone,setTimezone]=useState(cfg.timezone);
  const [reason,setReason]=useState("");
  const parsed=startLocal?localInputToUtc(startLocal,timezone):null;
  const valid=parsed&&!Number.isNaN(parsed.getTime());
  const projectedDeadline=valid?addBusinessHours(parsed,attempt.allowanceBusinessHours||9,{...cfg,timezone}):null;
  const projectedOutcome=(()=>{if(!valid)return null;const probe={...attempt,startedAtIso:parsed.toISOString(),deadlineIso:projectedDeadline?.toISOString()||null};return slaAttemptOutcome(probe);})();
  const wasNoncompliant=attempt.outcome===SLA_OUTCOMES.NONCOMPLIANT||!!attempt.breachedAtIso;
  const error=!startLocal?"Enter the corrected stage start.":!valid?"That start value could not be interpreted.":parsed>new Date()?"Corrected start cannot be in the future.":reason.trim().length<10?"Provide a correction reason of at least 10 characters.":"";
  return <Modal title={`Correct Unknown SLA ${MIDDOT} ${attempt.evaluationId}`} onClose={onCancel} widthClass="max-w-xl">
    <div className="space-y-4">
      <div className={`border border-slate-200 bg-slate-50 p-3 text-sm ${RADIUS.panel}`}>
        <p><b>Stage:</b> {attempt.stageType.replaceAll("_"," ")} {MIDDOT} attempt {attempt.attemptNumber}</p>
        <p className="mt-1"><b>Recorded start:</b> {attempt.startedAtIso||"Missing"}</p>
        <p className="mt-1"><b>Recorded deadline:</b> {attempt.deadlineIso||"Missing"}</p>
        <p className="mt-1"><b>Allowance:</b> {attempt.allowanceBusinessHours||9} business hours</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label>Corrected stage start</Label><Input type="datetime-local" className="mt-1.5" value={startLocal} onChange={e=>setStartLocal(e.target.value)}/></div>
        <div><Label>Interpreted in timezone</Label><Select value={timezone} onValueChange={setTimezone}><SelectTrigger className="mt-1.5"><SelectValue/></SelectTrigger><SelectContent>{BUSINESS_TIMEZONES.map(t=><SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent></Select></div>
      </div>
      <div><Label>Correction reason</Label><Input className="mt-1.5" value={reason} onChange={e=>setReason(e.target.value)} placeholder="Required, at least 10 characters, citing the reliable source data"/></div>
      {valid&&<div className={`border border-[#1B61C9]/30 bg-[#1B61C9]/5 p-3 text-sm ${RADIUS.panel}`}>
        <p><b>Resulting start:</b> {parsed.toISOString()}</p>
        <p className="mt-1"><b>Recalculated deadline:</b> {projectedDeadline?projectedDeadline.toISOString():EMDASH}</p>
        <p className="mt-1"><b>Resulting outcome:</b> {wasNoncompliant?`${SLA_OUTCOMES.NONCOMPLIANT} (permanent breach preserved)`:projectedOutcome}</p>
      </div>}
      {error&&<p className="text-sm text-[#D70015]">{error}</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" onClick={onCancel}>Cancel</Button><Button disabled={!!error} onClick={()=>onConfirm({startedAtIso:parsed.toISOString(),timezone,reason:reason.trim()})}><Save size={15}/> Apply correction</Button></div>
    </div>
  </Modal>;
}
function UnknownSlaQueue({data,onCorrect}) {
  const [target,setTarget]=useState(null);
  const rows=safeArray(data.evaluations).flatMap(e=>safeArray(e.slaAttempts).filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.UNKNOWN).map(a=>({...a,evaluationId:e.id,evaluation:e,missingData:[!a.startedAtIso&&"start timestamp",!a.deadlineIso&&"deadline",!a.timezoneSnapshot&&"timezone snapshot"].filter(Boolean).join(", ")||"Unclassifiable timestamps",classification:a.migrationBaselined?"Migration baselined":a.reconstructedFromMigrationSettings?"Reconstructed from migration settings":"Native"})));
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">Unknown SLA Queue</h2><p className="text-sm text-slate-500">Attempts that cannot be calculated because required timestamps or snapshots are missing. Corrections are audited and can never restore a recorded breach to compliant.</p></div>
    <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Unknown attempts" value={rows.length} tone="amber"/><MetricCard label="Legacy / migrated" value={rows.filter(r=>r.classification!=="Native").length}/><MetricCard label="Native records" value={rows.filter(r=>r.classification==="Native").length}/></div>
    <DataTable columns={[{key:"evaluationId",label:"Evaluation"},{key:"programCode",label:"Program"},{key:"stageType",label:"Stage"},{key:"startedAtIso",label:"Start"},{key:"deadlineIso",label:"Deadline"},{key:"missingData",label:"Missing / invalid"},{key:"classification",label:"Classification"},{key:"action",label:"Action"}]} rows={rows} rowKey={r=>r.id} pageSize={10} emptyMessage="No Unknown SLA attempts. Every attempt can currently be calculated." renderRow={r=><tr className="border-b" key={r.id}><td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{r.evaluationId}</td><td className="px-3 py-1.5">{r.programCode||EMDASH}</td><td className="px-3 py-1.5">{r.stageType.replaceAll("_"," ")}</td><td className="px-3 py-1.5">{r.startedAtIso||EMDASH}</td><td className="px-3 py-1.5">{r.deadlineIso||EMDASH}</td><td className="px-3 py-1.5 text-xs text-slate-600">{r.missingData}</td><td className="px-3 py-1.5"><Badge variant="outline">{r.classification}</Badge></td><td className="px-3 py-1.5"><Button size="sm" variant="outline" onClick={()=>setTarget(r)}>Correct</Button></td></tr>}/>
    {target&&<UnknownSlaCorrectionModal attempt={target} data={data} onCancel={()=>setTarget(null)} onConfirm={correction=>{onCorrect(target,correction);setTarget(null);}}/>}
  </div>;
}

function summarizeCategoryChanges(prior,next){const out=[];const byId=new Map(safeArray(prior).map(c=>[c.id,c]));const nextIds=new Set(safeArray(next).map(c=>c.id));safeArray(next).forEach(c=>{const old=byId.get(c.id);if(!old){out.push(`Create "${c.label}"`);return;}if(old.label!==c.label)out.push(`Rename "${old.label}" to "${c.label}"`);if((old.active!==false)!==(c.active!==false))out.push(`${c.active===false?"Deactivate":"Activate"} "${c.label}"`);if((old.order||0)!==(c.order||0))out.push(`Reorder "${c.label}"`);});safeArray(prior).forEach(c=>{if(!nextIds.has(c.id))out.push(`Remove "${c.label}"`);});return out;}
function BreachCategoryManagement({user,data,setData,onAudit}){
  const isAdmin=user.role==="Administrator";
  const allowed=data.programs.filter(p=>isAdmin||user.programs?.includes(p.name));
  const [programCode,setProgramCode]=useState(allowed[0]?.code||"");
  const [label,setLabel]=useState(""),[message,setMessage]=useState(""),[reason,setReason]=useState(""),[activation,setActivation]=useState("");
  const committed=safeArray(data.breachCategories).filter(c=>c.programCode===programCode).sort((a,b)=>(a.order||0)-(b.order||0));
  const [draft,setDraft]=useState(committed);
  useEffect(()=>{setDraft(safeArray(data.breachCategories).filter(c=>c.programCode===programCode).sort((a,b)=>(a.order||0)-(b.order||0)));setMessage("");},[programCode,data.breachCategories]);
  const sets=safeArray(data.breachCategoryChangeSets).filter(x=>!x.direct&&allowed.some(p=>p.code===x.programCode));
  const pendingForProgram=sets.find(x=>x.programCode===programCode&&x.status==="Pending Approval");
  const scheduledForProgram=sets.find(x=>x.programCode===programCode&&["Approved","Scheduled"].includes(x.status));
  const programTz=(safeArray(data.programSlaConfigs).find(c=>c.programCode===programCode)||{}).timezone||DEFAULT_TIMEZONE;
  const rows=isAdmin?committed:draft;
  const changes=isAdmin?[]:summarizeCategoryChanges(committed,draft);
  const notifyCategories=(event,set)=>setData(prev=>{const program=prev.programs.find(p=>p.code===set.programCode);const recipients=event==="Pending Approval"?prev.users.filter(u=>u.role==="Administrator"&&u.status==="Active"):prev.users.filter(u=>u.status==="Active"&&(u.role==="Administrator"||(["Program Director","QA Lead","Operational Lead"].includes(u.role)&&u.programs?.includes(program?.name))));const notes=dedupeNotifications(recipients.map(u=>makeNotification(u.id,`Breach category change set ${event.toLowerCase()} for ${program?.name||set.programCode}.`,set.id)),user.id);return {...prev,notifications:[...notes,...safeArray(prev.notifications)],notificationLedger:[...ledgerEntriesFor(notes,`Governance Breach Categories ${event}`,"Breach Category Change Set",set.id,set.programCode,user.id),...safeArray(prev.notificationLedger)]};});
  const commitDirect=(next,action,details)=>{setData(prev=>({...prev,breachCategories:[...safeArray(prev.breachCategories).filter(c=>c.programCode!==programCode),...next],breachCategoryChangeSets:[{id:makeV101Id("BCS"),programCode,direct:true,status:"Activated",action,actorUserId:user.id,actorName:user.name,atIso:new Date().toISOString(),details},...safeArray(prev.breachCategoryChangeSets)]}));onAudit({entityType:"Breach Category",entityId:programCode,action,details});};
  const mutate=(next,action,details)=>{if(isAdmin)commitDirect(next,action,details);else setDraft(next);setMessage("");};
  const create=()=>{const v=label.trim();if(!v)return;if(rows.some(c=>c.label.toLowerCase()===v.toLowerCase()))return setMessage("A category with this label already exists.");mutate([...rows,{id:makeV101Id("BREACH"),programCode,label:v,active:true,mandatory:false,order:rows.length+1}],"Breach Category Created",v);setLabel("");};
  const toggle=c=>{if(c.label==="Other")return setMessage("Other is mandatory and must always remain active.");mutate(rows.map(x=>x.id===c.id?{...x,active:x.active===false}:x),c.active===false?"Breach Category Activated":"Breach Category Deactivated",c.label);};
  const rename=(c,v)=>{const next=v.trim();if(!next||next===c.label)return;if(c.label==="Other")return;mutate(rows.map(x=>x.id===c.id?{...x,label:next}:x),"Breach Category Renamed",`${c.label} to ${next}; historical snapshots unchanged.`);};
  const move=(c,delta)=>{const ordered=[...rows];const i=ordered.findIndex(x=>x.id===c.id),j=i+delta;if(j<0||j>=ordered.length)return;[ordered[i],ordered[j]]=[ordered[j],ordered[i]];mutate(ordered.map((x,k)=>({...x,order:k+1})),"Breach Categories Reordered",c.label);};
  const submitSet=()=>{if(!changes.length)return setMessage("No changes to submit.");if(!reason.trim())return setMessage("A change-set rationale is required.");if(pendingForProgram)return setMessage("This program already has a pending change set. Withdraw it before submitting another.");if(scheduledForProgram)return setMessage("This program already has an approved change set awaiting activation.");if(activation&&localInputToUtc(activation,programTz)<=new Date())return setMessage("Scheduled activation must be in the future for this program timezone.");const set={id:makeV101Id("BCS"),programCode,status:"Pending Approval",priorCategories:committed,proposedCategories:draft,changeSummary:changes,requestedBy:user.name,requestedByUserId:user.id,requestedAtIso:new Date().toISOString(),activationAtIso:activation?localInputToUtc(activation,programTz).toISOString():null,activationTimezoneSnapshot:programTz,requestReason:reason};setData(prev=>({...prev,breachCategoryChangeSets:[set,...safeArray(prev.breachCategoryChangeSets)]}));onAudit({entityType:"Breach Category Change Set",entityId:set.id,action:"Pending Approval",details:`${programCode}; ${changes.length} change(s); ${reason}`});notifyCategories("Pending Approval",set);setReason("");setActivation("");setMessage("");};
  const decide=(set,status)=>{if(status!=="Withdrawn"&&!reason.trim())return setMessage("A decision reason is required.");setData(prev=>processScheduledActivations({...prev,breachCategoryChangeSets:safeArray(prev.breachCategoryChangeSets).map(x=>x.id===set.id?{...x,status,activationAtIso:(status==="Approved"&&!x.activationAtIso)?new Date().toISOString():x.activationAtIso,decisionReason:reason,decidedBy:user.name,decidedAtIso:new Date().toISOString()}:x)}));onAudit({entityType:"Breach Category Change Set",entityId:set.id,action:status,details:`${set.programCode}; ${reason}`});notifyCategories(status,set);setReason("");setMessage("");};
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>{user.role} governance</Badge><h2 className="mt-2 text-xl font-bold">Breach Category Management</h2><p className="text-sm text-slate-500">{isAdmin?"Administrator edits apply immediately. Historical attempt labels are never rewritten.":"Build one complete change set, then submit it for Administrator approval. Partial approval is not permitted."}</p></div>
    <Select value={programCode} onValueChange={setProgramCode}><SelectTrigger className="w-64"><SelectValue/></SelectTrigger><SelectContent>{allowed.map(p=><SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select>
    {isAdmin&&pendingForProgram&&<div className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>A Program Director change set is pending approval for this program. Direct edits you make now will be superseded if that set is approved and activated.</div>}
    {!isAdmin&&(pendingForProgram||scheduledForProgram)&&<div className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{pendingForProgram?"A change set is already pending approval for this program.":"An approved change set is awaiting activation for this program."}</div>}
    <Card className={SURFACE}><CardContent className="flex gap-2 p-4"><Input value={label} onChange={e=>setLabel(e.target.value)} placeholder="New category label"/><Button onClick={create}><Plus size={14}/> Add category</Button></CardContent></Card>
    {message&&<p className="text-sm text-[#D70015]">{message}</p>}
    <DataTable columns={[{key:"label",label:"Category"},{key:"active",label:"Status"},{key:"actions",label:"Actions"}]} rows={rows} rowKey={r=>r.id} renderRow={r=><tr key={r.id} className="border-b"><td className="px-3 py-1.5"><Input defaultValue={r.label} disabled={r.label==="Other"} onBlur={e=>rename(r,e.target.value)}/></td><td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(r.active===false?"Inactive":"Active")}>{r.active===false?"Inactive":"Active"}</Badge></td><td className="px-3 py-1.5"><div className="flex gap-1"><Button size="sm" variant="outline" onClick={()=>move(r,-1)}>Up</Button><Button size="sm" variant="outline" onClick={()=>move(r,1)}>Down</Button><Button size="sm" variant="outline" disabled={r.label==="Other"} onClick={()=>toggle(r)}>{r.active===false?"Activate":"Deactivate"}</Button></div></td></tr>}/>
    {!isAdmin&&<Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Pending change set</CardTitle></CardHeader><CardContent className="space-y-3">
      {changes.length===0?<p className="text-sm text-slate-500">No changes staged yet. Edit the categories above to build a change set.</p>:<ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">{changes.map((c,i)=><li key={i}>{c}</li>)}</ul>}
      <div className="grid gap-3 md:grid-cols-2"><div><Label>Scheduled activation (optional)</Label><Input type="datetime-local" value={activation} onChange={e=>setActivation(e.target.value)}/><p className="mt-1 text-xs text-slate-500">Interpreted in the program timezone ({programTz}).</p></div><div><Label>Change-set rationale</Label><Input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Required rationale"/></div></div>
      <div className="flex justify-end gap-2"><Button variant="outline" onClick={()=>{setDraft(committed);setMessage("");}}>Discard changes</Button><Button disabled={!changes.length||!reason.trim()} onClick={submitSet}><SendHorizonal size={15}/> Submit change set</Button></div>
    </CardContent></Card>}
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Change-set history</CardTitle></CardHeader><CardContent className="space-y-2">
      {isAdmin&&<div><Label>Decision reason</Label><Input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Required for approve, reject or cancel"/></div>}
      {sets.length===0&&<p className="text-sm text-slate-500">No change sets submitted yet.</p>}
      {sets.map(set=><div key={set.id} className={`border border-slate-200 bg-slate-50 p-3 text-sm ${RADIUS.panel}`}>
        <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{set.programCode}</Badge><Badge>{set.status}</Badge><span className="text-xs text-slate-500">{set.requestedBy} {MIDDOT} {new Date(set.requestedAtIso).toLocaleString()}</span></div>
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-slate-600">{safeArray(set.changeSummary).map((c,i)=><li key={i}>{c}</li>)}</ul>
        <p className="mt-1 text-xs text-slate-500">Activation: {set.activationAtIso?new Date(set.activationAtIso).toLocaleString():"On approval"}{set.requestReason?` ${MIDDOT} ${set.requestReason}`:""}</p>
        <div className="mt-2 flex flex-wrap gap-1">
          {isAdmin&&set.status==="Pending Approval"&&<><Button size="sm" disabled={!reason.trim()} onClick={()=>decide(set,set.activationAtIso?"Scheduled":"Approved")}>Approve set</Button><Button size="sm" variant="outline" disabled={!reason.trim()} onClick={()=>decide(set,"Rejected")}>Reject set</Button></>}
          {!isAdmin&&set.status==="Pending Approval"&&set.requestedByUserId===user.id&&<Button size="sm" variant="outline" onClick={()=>decide(set,"Withdrawn")}>Withdraw</Button>}
          {isAdmin&&["Approved","Scheduled"].includes(set.status)&&<Button size="sm" variant="outline" disabled={!reason.trim()} onClick={()=>decide(set,"Canceled")}>Cancel</Button>}
        </div>
      </div>)}
    </CardContent></Card>
  </div>;
}

function V101GovernanceView({user,data,setData,onAudit}){const readOnly=["QA Lead","Operational Lead"].includes(user.role);const allowed=data.programs.filter(p=>user.role==="Administrator"||user.programs?.includes(p.name));const [programCode,setProgramCode]=useState(allowed[0]?.code||""),[activation,setActivation]=useState(""),[reason,setReason]=useState("");const existing=safeArray(data.programSlaConfigs).find(c=>c.programCode===programCode)||makeProgramSlaConfig(allowed.find(p=>p.code===programCode)||{code:programCode});const [form,setForm]=useState(existing),[formError,setFormError]=useState(""),isAdmin=user.role==="Administrator";const allowanceLocked=readOnly||!isAdmin;const notifyGovernance=(event,request)=>setData(prev=>{const program=prev.programs.find(p=>p.code===request.programCode);let recipients=[];if(event==="Pending Approval")recipients=prev.users.filter(u=>u.role==="Administrator"&&u.status==="Active");else recipients=prev.users.filter(u=>u.status==="Active"&&(u.role==="Administrator"||(["Program Director","QA Lead","Operational Lead"].includes(u.role)&&u.programs?.includes(program?.name))));const notes=dedupeNotifications(recipients.map(u=>makeNotification(u.id,`SLA configuration request ${event.toLowerCase()} for ${program?.name||request.programCode}.`,request.id)),user.id);return {...prev,notifications:[...notes,...safeArray(prev.notifications)],notificationLedger:[...ledgerEntriesFor(notes,`Governance ${event}`,"SLA Configuration Request",request.id,request.programCode,user.id),...safeArray(prev.notificationLedger)]};});useEffect(()=>setForm(safeArray(data.programSlaConfigs).find(c=>c.programCode===programCode)||makeProgramSlaConfig(allowed.find(p=>p.code===programCode)||{code:programCode})),[programCode]);const validationError=()=>{if(!form.timezone)return "Select a program timezone.";const validClock=v=>/^\d{2}:\d{2}$/.test(String(v||""));if(!validClock(form.businessStart)||!validClock(form.businessEnd))return "Business start and end must both be valid times.";if(v101ClockMinutes(form.businessEnd)<=v101ClockMinutes(form.businessStart))return "Business end must be later than business start.";const flat=Object.values(form.allowancesBusinessHours||{}).flatMap(v=>v&&typeof v==="object"?Object.values(v):[v]);if(flat.some(v=>!Number.isFinite(Number(v))||Number(v)<=0))return "Every stage allowance must be a positive number of business hours.";if(activation&&localInputToUtc(activation,form.timezone)<=new Date())return "Scheduled activation must be in the future for this program timezone.";if(safeArray(data.slaConfigurationRequests).some(r=>r.programCode===programCode&&["Pending Approval","Approved","Scheduled"].includes(r.status)))return "This program already has a pending or scheduled SLA change.";return "";};const submit=()=>{const err=validationError();if(err)return setFormError(err);setFormError("");const activationAtIso=activation?localInputToUtc(activation,form.timezone).toISOString():new Date().toISOString();const req={id:makeV101Id("REQ"),programCode,priorConfig:existing,proposedConfig:{...form,programCode},status:isAdmin?(activation?"Scheduled":"Approved"):"Pending Approval",requestedBy:user.name,requestedByUserId:user.id,requestedAtIso:new Date().toISOString(),activationAtIso:isAdmin||activation?activationAtIso:null,activationTimezoneSnapshot:form.timezone,requestReason:reason};setData(prev=>processScheduledActivations({...prev,slaConfigurationRequests:[req,...safeArray(prev.slaConfigurationRequests)]}));onAudit({entityType:"SLA Configuration Request",entityId:req.id,action:req.status,details:`${programCode}; activation ${activationAtIso}; ${reason}`});notifyGovernance(req.status,req);};const transition=(r,status)=>{setData(prev=>processScheduledActivations({...prev,slaConfigurationRequests:safeArray(prev.slaConfigurationRequests).map(x=>x.id===r.id?{...x,status,activationAtIso:(status==="Approved"&&!x.activationAtIso)?new Date().toISOString():x.activationAtIso,decisionReason:reason,decidedBy:user.name,decidedAtIso:new Date().toISOString()}:x)}));onAudit({entityType:"SLA Configuration Request",entityId:r.id,action:status,details:`${r.programCode}; ${reason}`});notifyGovernance(status,r);};return <div className={SPACE.sectionGap}><div><Badge className={WORKSPACE_BADGE}>{user.role} governance</Badge><h2 className="mt-2 text-xl font-bold">Program SLA Governance</h2></div><Card className={SURFACE}><CardContent className="grid gap-3 p-4 md:grid-cols-3"><Select value={programCode} onValueChange={setProgramCode}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{allowed.map(p=><SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select><Select value={form.timezone||DEFAULT_TIMEZONE} disabled={readOnly} onValueChange={timezone=>setForm({...form,timezone})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{BUSINESS_TIMEZONES.map(t=><SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent></Select><Input type="datetime-local" disabled={readOnly} value={activation} onChange={e=>setActivation(e.target.value)}/><div><Label>Business start</Label><Input type="time" disabled={readOnly} value={form.businessStart||"09:00"} onChange={e=>setForm({...form,businessStart:e.target.value})}/></div><div><Label>Business end</Label><Input type="time" disabled={readOnly} value={form.businessEnd||"18:00"} onChange={e=>setForm({...form,businessEnd:e.target.value})}/></div><div><Label>Working days</Label><Input disabled value="Monday through Friday"/></div>{Object.entries({qas_submission:"QAS Submission",qas_rework:"QAS Rework",ops_coaching:"Ops Coaching",qa_lead_verification:"QA Lead Verification"}).map(([k,l])=><div key={k}><Label>{l} allowance</Label><Input type="number" min="1" disabled={allowanceLocked} value={form.allowancesBusinessHours?.[k]||9} onChange={e=>setForm({...form,allowancesBusinessHours:{...form.allowancesBusinessHours,[k]:Number(e.target.value)}})}/></div>)}<div><Label>QA Review Critical</Label><Input type="number" disabled={allowanceLocked} value={form.allowancesBusinessHours?.qa_lead_review?.Critical||2} onChange={e=>setForm({...form,allowancesBusinessHours:{...form.allowancesBusinessHours,qa_lead_review:{...form.allowancesBusinessHours.qa_lead_review,Critical:Number(e.target.value)}}})}/></div><div><Label>QA Review High</Label><Input type="number" disabled={allowanceLocked} value={form.allowancesBusinessHours?.qa_lead_review?.High||9} onChange={e=>setForm({...form,allowancesBusinessHours:{...form.allowancesBusinessHours,qa_lead_review:{...form.allowancesBusinessHours.qa_lead_review,High:Number(e.target.value)}}})}/></div><div><Label>QA Review Medium / Meets</Label><Input type="number" disabled={allowanceLocked} value={form.allowancesBusinessHours?.qa_lead_review?.Medium||18} onChange={e=>setForm({...form,allowancesBusinessHours:{...form.allowancesBusinessHours,qa_lead_review:{...form.allowancesBusinessHours.qa_lead_review,Medium:Number(e.target.value),"Meets Standard":Number(e.target.value)}}})}/></div>{!isAdmin&&!readOnly&&<p className="md:col-span-3 text-xs text-slate-500">Program Directors may propose timezone, business start and business end. Stage allowances are Administrator-managed and are shown read-only.</p>}<div className="md:col-span-3"><Label>Governance reason</Label><Input value={reason} disabled={readOnly} onChange={e=>setReason(e.target.value)} placeholder="Required rationale"/></div>{formError&&<div role="alert" className={`md:col-span-3 border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3 text-sm text-[#D70015] ${RADIUS.panel}`}>{formError}</div>}<div className="md:col-span-3 flex justify-end">{readOnly?<p className="text-sm text-slate-500">Read-only view for your assigned programs. Contact an Administrator or Program Director to request a change.</p>:<Button disabled={!reason.trim()} onClick={submit}>{isAdmin?(activation?"Schedule approved change":"Approve direct change"):"Submit proposal"}</Button>}</div></CardContent></Card><DataTable columns={[{key:"programCode",label:"Program"},{key:"status",label:"Status"},{key:"requestedBy",label:"Requested By"},{key:"activationAtIso",label:"Activation"},{key:"actions",label:"Actions"}]} rows={safeArray(data.slaConfigurationRequests).filter(r=>allowed.some(p=>p.code===r.programCode))} rowKey={r=>r.id} renderRow={r=><tr key={r.id} className="border-b"><td className="px-3 py-1.5">{r.programCode}</td><td className="px-3 py-1.5"><Badge>{r.status}</Badge></td><td className="px-3 py-1.5">{r.requestedBy}</td><td className="px-3 py-1.5">{r.activationAtIso||EMDASH}</td><td className="px-3 py-1.5"><div className="flex gap-1">{readOnly&&EMDASH}{!readOnly&&isAdmin&&r.status==="Pending Approval"&&<><Button size="sm" disabled={!reason.trim()} onClick={()=>transition(r,r.activationAtIso?"Scheduled":"Approved")}>Approve</Button><Button size="sm" variant="outline" disabled={!reason.trim()} onClick={()=>transition(r,"Rejected")}>Reject</Button></>}{!readOnly&&!isAdmin&&r.status==="Pending Approval"&&<Button size="sm" variant="outline" onClick={()=>transition(r,"Withdrawn")}>Withdraw</Button>}{!readOnly&&isAdmin&&["Approved","Scheduled"].includes(r.status)&&<Button size="sm" variant="outline" onClick={()=>transition(r,"Canceled")}>Cancel</Button>}</div></td></tr>}/><Card className={SURFACE}><CardHeader><CardTitle className="text-base">Configuration History</CardTitle></CardHeader><CardContent>{safeArray(data.slaConfigurationHistory).filter(h=>allowed.some(p=>p.code===h.programCode)).map(h=><div key={h.id} className="border-b py-2 text-sm">{h.programCode} version {h.newConfig?.version} activated {new Date(h.activatedAtIso).toLocaleString()}</div>)}</CardContent></Card></div>}

export default function App() {
  const [data, setData] = useState(() => normalizeAppData(cloneSeed()));
  const [serverReady,setServerReady]=useState(false);
  const [serverError,setServerError]=useState("");
  const [user, setUser] = useState(null);
  const [section, setSection] = useState("dashboard");
  const [editingDraft, setEditingDraft] = useState(null);
  const [viewingEvaluation, setViewingEvaluation] = useState(null);
  const [drillDown, setDrillDown] = useState(null);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const roleNav = navigation[user?.role] || [];
  useHashRoute(section, setSection, roleNav, viewingEvaluation?.id || editingDraft?.id);

  useEffect(() => {
    if (!user) return;
    const onKeyDown = e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(o => !o);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [user]);

useEffect(() => {
if (!user) return;
 
setServerReady(false);
let active = true;
 
const loadLatest = async () => {
try {
const remote = await apiGetState();
 
if (!active) return;
 
setData(normalizeAppData(remote));
setServerError("");
} catch (err) {
if (active) setServerError(err.message);
}
};
 
loadLatest().then(() => {
if (active) setServerReady(true);
});
 
const interval = setInterval(loadLatest, 30000);
 
return () => {
active = false;
clearInterval(interval);
};
}, [user?.id]);
  useEffect(()=>{if(!user||!serverReady)return;const t=setTimeout(()=>apiSaveState(data).catch(err=>setServerError(err.message)),250);return()=>clearTimeout(t);},[data,user,serverReady]);
  useEffect(()=>{const process=()=>setData(prev=>processScheduledActivations(prev));process();const id=setInterval(process,60000);const visible=()=>{if(document.visibilityState==="visible")process();};document.addEventListener("visibilitychange",visible);return()=>{clearInterval(id);document.removeEventListener("visibilitychange",visible);};},[]);

  const logAudit = event => setData(prev=>({ ...prev, auditEvents: [{ id:`AUD-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, timestamp:new Date().toLocaleString(), actor:user?.name||"System", role:user?.role||"System", ...event }, ...prev.auditEvents] }));
  const setCareNavigators = updater => setData(prev=>({ ...prev, careNavigators: typeof updater === "function" ? updater(prev.careNavigators) : updater }));
  const setUsers = updater => setData(prev=>({ ...prev, users: typeof updater === "function" ? updater(prev.users) : updater }));
  const setReports = updater => setData(prev=>({ ...prev, reports: typeof updater === "function" ? updater(prev.reports || []) : updater }));
  const setReportDefinitions = updater => setData(prev=>({ ...prev, reportDefinitions: typeof updater === "function" ? updater(prev.reportDefinitions || []) : updater }));
  const setFlags = updater => setData(prev=>({ ...prev, flags: typeof updater === "function" ? updater(prev.flags || []) : updater }));
  const setRubrics = updater => setData(prev=>({ ...prev, rubrics: typeof updater === "function" ? updater(prev.rubrics || []) : updater }));
  const setPrograms = updater => setData(prev=>({ ...prev, programs: typeof updater === "function" ? updater(prev.programs || []) : updater }));
  const setEvaluations = updater => setData(prev=>({ ...prev, evaluations: typeof updater === "function" ? updater(prev.evaluations || []) : updater }));
  const setNotifications = updater => setData(prev=>({ ...prev, notifications: typeof updater === "function" ? updater(prev.notifications || []) : updater }));
  const pushNotifications = (list,type="Workflow",entityType="Record",programCode=null,actorUserId=user?.id,attemptId=null) => {
    if (!list?.length) return;
    const seen=new Set();
    const clean=safeArray(list).filter(n=>{
      if(n.recipientUserId===actorUserId)return false;
      const key=notificationKey(type,attemptId||n.entityId,n.recipientUserId);
      if(seen.has(key))return false;
      seen.add(key);return true;
    });
    if(!clean.length) return;
    setData(prev=>({...prev,notifications:[...clean,...safeArray(prev.notifications)],notificationLedger:[...ledgerEntriesFor(clean,type,entityType,null,programCode,actorUserId,attemptId),...safeArray(prev.notificationLedger)]}));
  };
  const markNotificationRead = id => setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  const markAllNotificationsRead = () => setNotifications(prev => prev.map(n => n.recipientUserId === user?.id ? { ...n, read: true } : n));

  const upsertEvaluation = record => setEvaluations(prev => prev.some(e => e.id === record.id) ? prev.map(e => e.id === record.id ? record : e) : [...prev, record]);
  const allocateNewEvaluationId = useCallback(() => {
    const { id, lastNumber } = allocateEvaluationId(data);
    setData(prev => ({ ...prev, sequences: { ...(prev.sequences || {}), evaluation: { prefix: EVALUATION_ID_PREFIX, lastNumber: Math.max(lastNumber, Number(prev.sequences?.evaluation?.lastNumber) || 0), padding: 0 } } }));
    return id;
  }, [data]);

  const navigateTo = id => { setEditingDraft(null); setViewingEvaluation(null); setDrillDown(null); setSection(id); };

  const handleEncounterStart=partial=>{const existing=(data.evaluations||[]).find(e=>e.id===partial.id);if(existing?.encounterDateTimeFirstEnteredAtIso)return;const cfg=getProgramSlaConfig(data,partial);let draft={...(existing||{}),...partial};if(!activeSlaAttempt(draft))draft=appendStageAttempt(draft,SLA_STAGE_TYPES.QAS_SUBMISSION,user,partial.encounterDateTimeFirstEnteredAtIso,cfg,null,"Valid Encounter Date/Time first entered");upsertEvaluation(draft);logAudit({entityType:"Evaluation",entityId:partial.id,action:"QAS Submission SLA Started",details:`First valid Encounter Date/Time entered at ${partial.encounterDateTimeFirstEnteredAtIso}.`});};
  const handleSaveDraft = record => {
    const isNew = !(data.evaluations || []).some(e => e.id === record.id);
    let saved = record;
    if (record.encounterDateTime && !safeArray(record.slaAttempts).some(a => a.stageType === SLA_STAGE_TYPES.QAS_SUBMISSION && !a.completedAtIso)) {
      const encounter = validV101Date(record.encounterDateTime);
      if (encounter && encounter <= new Date()) {
        const config = getProgramSlaConfig(data, record);
        saved = appendStageAttempt({...record, qasSubmissionState:"Active", encounterDateTimeFirstEnteredAtIso:record.encounterDateTimeFirstEnteredAtIso||new Date().toISOString()}, SLA_STAGE_TYPES.QAS_SUBMISSION, user, record.encounterDateTimeFirstEnteredAtIso||new Date().toISOString(), config, null, "Valid Encounter Date/Time first persisted");
      }
    }
    upsertEvaluation(saved);
    const cnCorrection=safeArray(record.careNavigatorCorrectionHistory).at(-1);
    const priorCnCorrections=safeArray((data.evaluations||[]).find(e=>e.id===record.id)?.careNavigatorCorrectionHistory).length;
    if(cnCorrection&&safeArray(record.careNavigatorCorrectionHistory).length>priorCnCorrections){
      logAudit({ entityType: "Evaluation", entityId: record.id, action: "Care Navigator Corrected", details: `${cnCorrection.fromName||"Unassigned"} to ${cnCorrection.toName||"Unassigned"}; program ${cnCorrection.programCode||record.programCode} unchanged; historical recurrence not transferred.` });
    }
    logAudit({ entityType: "Evaluation", entityId: record.id, action: isNew ? "Draft Saved" : "Draft Updated", details: `${record.programName || record.programCode || "No program"}; CN ${record.cn || "unassigned"}; status ${record.status}.` });
    setEditingDraft(null);
    setSection("my-evaluations");
  };

  const handleSubmitEvaluation = record => {
    const submittedAtIso = new Date().toISOString();
    const config = getProgramSlaConfig(data, record);
    const severity = computeEffectiveSeverity(record);
    const isRework = record.status === "Returned to QAS for Rework" || safeArray(record.slaAttempts).some(a => a.stageType === SLA_STAGE_TYPES.QAS_REWORK && !a.completedAtIso);
    let stamped = { ...record, status:"Submitted for QA Lead Review", owner:"QA Lead", submittedAtIso, currentVersionNumber:safeArray(record.versions).length+1 };
    const active = activeSlaAttempt(stamped);
    if (active && (active.stageType === SLA_STAGE_TYPES.QAS_SUBMISSION || active.stageType === SLA_STAGE_TYPES.QAS_REWORK)) stamped = closeActiveSlaAttempt(stamped, submittedAtIso, isRework ? "Rework resubmitted" : "Initial submission", null);
    stamped = {...stamped, versions:[...safeArray(stamped.versions), makeEvaluationVersion(stamped, isRework ? "Rework resubmitted" : "Submitted for QA Lead Review", user)]};
    stamped = appendStageAttempt(stamped, SLA_STAGE_TYPES.QA_LEAD_REVIEW, "QA Lead", submittedAtIso, config, severity, isRework ? "Rework resubmitted for QA Lead Review" : "Submitted for QA Lead Review");
    const ttsSnap=makeTimeToSubmitSnapshot(stamped,data,submittedAtIso);if(ttsSnap)stamped={...stamped,timeToSubmitBusinessHours:ttsSnap.businessHours,timeToSubmitSnapshot:stamped.timeToSubmitSnapshot||ttsSnap,timeToSubmitHistory:[...safeArray(stamped.timeToSubmitHistory),ttsSnap]};
    if(isRework){const review=activeSlaAttempt(stamped);stamped={...stamped,reworkHistory:safeArray(stamped.reworkHistory).map((r,i,a)=>i===a.length-1&&r.status==="Returned"?{...r,resubmittedAtIso:submittedAtIso,resubmittedByUserId:user.id,resubmittedVersionNumber:safeArray(stamped.versions).length,newQaLeadReviewAttemptId:review?.id||null,scoreBefore:r.scoreBefore??stamped.versions.at(-2)?.snapshot?.score??null,scoreAfter:stamped.score,classificationBefore:r.classificationBefore??stamped.versions.at(-2)?.snapshot?.scoreClassification?.label??null,classificationAfter:stamped.scoreClassification?.label,effectiveSeverityBefore:r.effectiveSeverityBefore??stamped.versions.at(-2)?.snapshot?.effectiveSeverity??null,effectiveSeverityAfter:computeEffectiveSeverity(stamped),correctedFields:diffEvaluationVersions(stamped.versions.at(-2)?.snapshot,stamped),status:"Resubmitted"}:r)};}
    upsertEvaluation(stamped);
    const cnFix=safeArray(record.careNavigatorCorrectionHistory).at(-1);
    const priorCnFixes=safeArray((data.evaluations||[]).find(e=>e.id===record.id)?.careNavigatorCorrectionHistory).length;
    if(cnFix&&safeArray(record.careNavigatorCorrectionHistory).length>priorCnFixes){
      logAudit({ entityType: "Evaluation", entityId: record.id, action: "Care Navigator Corrected", details: `${cnFix.fromName||"Unassigned"} to ${cnFix.toName||"Unassigned"}; program unchanged; historical recurrence not transferred.` });
    }
    logAudit({ entityType: "Evaluation", entityId: record.id, action: "Submitted for QA Lead Review", details: `${record.programName || record.programCode}; CN ${record.cn}; score ${record.score}%.` });
    if (isHighOrCritical(record.scoreClassification)) {
      pushNotifications(notifyProgramQALeads(data.users || [], record.programName, `${record.scoreClassification.label} evaluation ${record.id} (${record.cn}) submitted for QA review.`, record.id));
    }
    setEditingDraft(null);
    setSection("my-evaluations");
  };

  const softDeleteRecord = (type, entityId, label, snapshot) => {
    setData(prev => ({ ...prev, deletedRecords: [{ id: `DEL-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type, entityId, label, snapshot, deletedAt: new Date().toISOString(), deletedBy: user?.name || "System", restoredAt: null }, ...(prev.deletedRecords || [])] }));
  };
  const restoreDeletedRecord = delId => {
    const entry = (data.deletedRecords || []).find(d => d.id === delId);
    if (!entry || entry.restoredAt) return;
    if (entry.type === "Evaluation") setEvaluations(prev=>{if(prev.some(e=>e.id===entry.snapshot.id))return prev;let restored={...entry.snapshot,slaAttempts:[]};if(restored.encounterDateTime){const cfg=getProgramSlaConfig(data,restored);restored=appendStageAttempt({...restored,qasSubmissionState:"Active"},SLA_STAGE_TYPES.QAS_SUBMISSION,{id:restored.qasId,name:restored.qas},new Date().toISOString(),cfg,null,"Draft restored");}return [...prev,restored];});
    else if (entry.type === "Application User") setUsers(prev => prev.some(u => u.id === entry.snapshot.id) ? prev : [...prev, entry.snapshot]);
    else if (entry.type === "Program") setPrograms(prev => prev.some(p => p.id === entry.snapshot.id) ? prev : [...prev, entry.snapshot]);
    setData(prev => ({ ...prev, deletedRecords: (prev.deletedRecords || []).map(d => d.id === delId ? { ...d, restoredAt: new Date().toISOString() } : d) }));
    logAudit({ entityType: entry.type, entityId: entry.entityId, action: `${entry.type} Restored`, details: `${entry.label} restored from Recently Deleted.` });
  };

  const handleDeleteDraft = record => {
    setEvaluations(prev => prev.filter(e => e.id !== record.id));
    logAudit({ entityType: "Evaluation", entityId: record.id, action: "Draft Deleted", details: `${record.programName || record.programCode || "No program"}; CN ${record.cn || "unassigned"}.` });
    softDeleteRecord("Evaluation", record.id, `${record.id} ${MIDDOT} ${record.programName || record.programCode || "No program"} ${MIDDOT} CN ${record.cn || "unassigned"}`, {...record,slaAttempts:[],qasSubmissionState:record.encounterDateTime?"Awaiting Restore":"SLA Start Missing"});
  };

  const handleOpenDraft = record => { setEditingDraft(record); setSection("new-evaluation"); };
  const handleViewEvaluation = record => { setDrillDown(null); setViewingEvaluation(record); setSection("view-evaluation"); };
  const handleOpenReviewDetail = record => { setViewingEvaluation(record); setSection("qa-review-detail"); };
  const handleEncounterCorrect=(record,value,reason)=>{const prior=record.encounterDateTime,at=new Date().toISOString(),cfg=getProgramSlaConfig(data,record);const priorTts=record.submittedAtIso&&prior?businessHoursBetween(prior,record.submittedAtIso,cfg):null,nextTts=record.submittedAtIso?businessHoursBetween(value,record.submittedAtIso,cfg):null;let next={...record,encounterDateTime:value,timeToSubmitBusinessHours:nextTts,encounterCorrectionHistory:[...safeArray(record.encounterCorrectionHistory),{priorValue:prior,correctedValue:value,actorUserId:user.id,actorName:user.name,actorRole:user.role,correctedAtIso:at,workflowContext:record.status,relatedVersionNumber:safeArray(record.versions).length,priorTimeToSubmit:priorTts,recalculatedTimeToSubmit:nextTts}]};const subIndex=safeArray(next.slaAttempts).findIndex(a=>a.stageType===SLA_STAGE_TYPES.QAS_SUBMISSION);if(subIndex>=0){const priorAttempt=next.slaAttempts[subIndex],cfg2={timezone:priorAttempt.timezoneSnapshot,businessStart:priorAttempt.businessStartSnapshot,businessEnd:priorAttempt.businessEndSnapshot,workingDays:priorAttempt.workingDaysSnapshot};const recalculatedDeadline=addBusinessHours(priorAttempt.startedAtIso,priorAttempt.allowanceBusinessHours,cfg2);next={...next,slaAttempts:next.slaAttempts.map((a,i)=>i===subIndex?{...a,deadlineIso:recalculatedDeadline.toISOString(),correctionHistory:[...safeArray(a.correctionHistory),{actor:user.name,actorUserId:user.id,atIso:at,reason,priorEncounterDateTime:prior,correctedEncounterDateTime:value,priorDeadlineIso:a.deadlineIso,recalculatedDeadlineIso:recalculatedDeadline.toISOString()}],outcome:a.outcome===SLA_OUTCOMES.NONCOMPLIANT?SLA_OUTCOMES.NONCOMPLIANT:a.outcome,breachedAtIso:a.breachedAtIso}:a)};}next={...next,timeToSubmitHistory:[...safeArray(next.timeToSubmitHistory),makeTimeToSubmitSnapshot(next,data,at)],versions:[...safeArray(next.versions),makeEvaluationVersion(next,"Encounter Date/Time correction",user)]};upsertEvaluation(next);logAudit({entityType:"Evaluation",entityId:record.id,action:"Encounter Date/Time Corrected",details:`${prior} to ${value}. Reason: ${reason}`});setViewingEvaluation(next);};
  const handleReassign=(record,newOwner,reason)=>{const prior=activeSlaAttempt(record)?.ownershipHistory?.at(-1)?.ownerName;const next=reassignActiveAttempt(record,newOwner,user,reason);upsertEvaluation(next);logAudit({entityType:"SLA Attempt",entityId:activeSlaAttempt(next)?.id||record.id,action:"Active SLA Reassigned",details:`${prior||"Unassigned"} to ${newOwner.name}. Deadline preserved. Reason: ${reason}`});pushNotifications(notifyUserByName(data.users,newOwner.name,`Evaluation ${record.id} was reassigned to you without changing its SLA deadline.`,record.id),"Reassignment","SLA Attempt",record.programCode,user.id,activeSlaAttempt(next)?.id);setViewingEvaluation(next);};
  const handleAdminReopen=(record,destination,reason,breach)=>{const at=new Date().toISOString(),cfg=getProgramSlaConfig(data,record);let next=closeActiveSlaAttempt(record,at,"Ended by Administrative Reopening",breach);const seq=safeArray(next.administrativeReopenings).length+1;next={...next,administrativeReopenings:[...safeArray(next.administrativeReopenings),{sequence:seq,reason,destination,actorUserId:user.id,actorName:user.name,reopenedAtIso:at,endedAttemptId:activeSlaAttempt(record)?.id||null}],versions:[...safeArray(next.versions),makeEvaluationVersion(next,`Administrator reopening to ${destination}`,user)]};if(destination==="QAS Rework"){next=appendStageAttempt({...next,status:"Returned to QAS for Rework",owner:next.qas},SLA_STAGE_TYPES.QAS_REWORK,{id:next.qasId,name:next.qas},at,cfg,null,"Administrator reopening");}else{next=appendStageAttempt({...next,status:"Submitted for QA Lead Review",owner:"QA Lead"},SLA_STAGE_TYPES.QA_LEAD_REVIEW,"QA Lead",at,cfg,computeEffectiveSeverity(next),"Administrator reopening");}next={...next,administrativeReopenings:safeArray(next.administrativeReopenings).map((r,i,a)=>i===a.length-1?{...r,newAttemptId:activeSlaAttempt(next)?.id||null,createdVersionNumber:safeArray(next.versions).length}:r)};upsertEvaluation(next);logAudit({entityType:"Evaluation",entityId:next.id,action:"Administrator Reopening",details:`Reopened to ${destination}. Reason: ${reason}`});if(destination==="QAS Rework")pushNotifications(notifyUserByName(data.users||[],next.qas,`Evaluation ${next.id} was reopened to QAS Rework.`,next.id));else pushNotifications(notifyProgramQALeads(data.users||[],next.programName,`Evaluation ${next.id} was reopened to QA Lead Review.`,next.id));setViewingEvaluation(next);};

  const handleQAReviewDecision = (evaluationId, decision) => {
    const current = (data.evaluations || []).find(e => e.id === evaluationId);
    if (!current) return;
    const nowIso = new Date().toISOString();
    const nowStr = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const config = getProgramSlaConfig(data, current);
    const breach = decision.breach || null;
    let transitioned = closeActiveSlaAttempt(current, nowIso, decision.choice, breach);
    if (decision.choice === "Assigned to Operations") transitioned = appendStageAttempt(transitioned, SLA_STAGE_TYPES.OPS_COACHING, decision.assignedTo, nowIso, config, null, "Assigned to Operations");
    if (decision.choice === "Return to QAS for Rework") {
      transitioned = appendStageAttempt(transitioned, SLA_STAGE_TYPES.QAS_REWORK, {id:current.qasId,name:current.qas}, nowIso, config, null, "Returned to QAS for Rework");
      const ra=activeSlaAttempt(transitioned);
      transitioned={...transitioned,reworkHistory:[...safeArray(transitioned.reworkHistory),{sequence:safeArray(transitioned.reworkHistory).length+1,returnReason:decision.comments,returnedByUserId:user.id,returnedByName:user.name,returnedAtIso:nowIso,qasReworkAttemptId:ra?.id||null,returnedVersionNumber:safeArray(transitioned.versions).length,status:"Returned"}]};
    }
    const nextStatus = decision.choice === "Not Escalated" ? "Completed / Closed" : decision.choice === "Return to QAS for Rework" ? "Returned to QAS for Rework" : "Assigned to Operations";
    const updated = {
      ...transitioned, status: nextStatus, owner: decision.choice === "Not Escalated" ? "QA Lead" : decision.choice === "Return to QAS for Rework" ? current.qas : decision.assignedTo,
      reviewDecision: decision.choice, reviewComments: decision.comments,
      assignedTo: decision.choice === "Assigned to Operations" ? decision.assignedTo : (current.assignedTo || ""),
      reviewedBy: user.name, reviewedAt: nowStr, updated: nowStr,
      assignedToOpsAtIso: decision.choice === "Assigned to Operations" ? nowIso : (current.assignedToOpsAtIso || null),
      closedAtIso: decision.choice === "Not Escalated" ? nowIso : (current.closedAtIso || null),
    };
    upsertEvaluation(updated);
    logAudit({
      entityType: "Evaluation", entityId: evaluationId,
      action: decision.choice === "Not Escalated" ? "Not Escalated - Closed" : decision.choice === "Return to QAS for Rework" ? "Returned to QAS for Rework" : "Assigned to Operations",
      details: decision.choice === "Not Escalated" ? `Closed by ${user.name}.${decision.comments ? " Comments: " + decision.comments : ""}` : decision.choice === "Return to QAS for Rework" ? `Returned to ${current.qas} by ${user.name}. Reason: ${decision.comments}.` : `Assigned to ${decision.assignedTo} by ${user.name}. Instructions: ${decision.comments || "None provided"}.`,
    });
    if (decision.choice === "Return to QAS for Rework") { pushNotifications(notifyUserByName(data.users || [], current.qas, `Evaluation ${evaluationId} was returned to you for rework.`, evaluationId)); }
    if (decision.choice === "Assigned to Operations" && decision.assignedTo) {
      pushNotifications(notifyUserByName(data.users || [], decision.assignedTo, `Evaluation ${evaluationId} (${current.cn}) has been assigned to you for coaching.`, evaluationId));
    }
    setViewingEvaluation(null);
    setSection("qa-review");
  };

  const handleBulkAssign = (evaluationIds, assignedTo, instructions) => {
    const nowIso = new Date().toISOString();
    const nowStr = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    evaluationIds.forEach(id => {
      const current = (data.evaluations || []).find(e => e.id === id);
      if (!current) return;
      const config = getProgramSlaConfig(data, current);
      let transitioned = closeActiveSlaAttempt(current, nowIso, "Assigned to Operations (bulk)", null);
      transitioned = appendStageAttempt(transitioned, SLA_STAGE_TYPES.OPS_COACHING, assignedTo, nowIso, config, null, "Assigned to Operations (bulk)");
      const updated = { ...transitioned, status: "Assigned to Operations", owner: assignedTo, reviewDecision: "Assigned to Operations", reviewComments: instructions, assignedTo, reviewedBy: user.name, reviewedAt: nowStr, updated: nowStr, assignedToOpsAtIso: nowIso };
      upsertEvaluation(updated);
      logAudit({ entityType: "Evaluation", entityId: id, action: "Assigned to Operations", details: `Assigned to ${assignedTo} by ${user.name} (bulk action). Instructions: ${instructions || "None provided"}.` });
      pushNotifications(notifyUserByName(data.users || [], assignedTo, `Evaluation ${id} (${current.cn}) has been assigned to you for coaching.`, id));
    });
  };

  const handleOpenCoaching = record => { setViewingEvaluation(record); setSection("coaching-response"); };

  const handleSaveCoachingDraft = (evaluationId, response) => {
    const current = (data.evaluations || []).find(e => e.id === evaluationId);
    if (!current) return;
    upsertEvaluation({ ...current, coachingResponse: response, updated: response.submittedAt });
    logAudit({ entityType: "Evaluation", entityId: evaluationId, action: "Coaching Draft Saved", details: `Draft saved by ${user.name}.` });
    setViewingEvaluation(null);
    setSection("my-escalations");
  };

  const handleSubmitCoaching = (evaluationId, response) => {
    const current = (data.evaluations || []).find(e => e.id === evaluationId);
    if (!current) return;
    const coachingSubmittedAtIso = new Date().toISOString();
    const config = getProgramSlaConfig(data, current);
    const breach = response.breach || null;
    let transitioned = closeActiveSlaAttempt(current, coachingSubmittedAtIso, "Coaching response submitted", breach);
    transitioned = appendStageAttempt(transitioned, SLA_STAGE_TYPES.QA_LEAD_VERIFICATION, "QA Lead", coachingSubmittedAtIso, config, null, "Coaching response submitted");
    upsertEvaluation({ ...transitioned, coachingResponse: response, status: "Coaching Delivered by Ops", updated: response.submittedAt, coachingSubmittedAtIso });
    logAudit({ entityType: "Evaluation", entityId: evaluationId, action: "Coaching Delivered", details: `Coaching submitted by ${user.name}. Notes: ${response.notes}` });
    pushNotifications(notifyProgramQALeads(data.users || [], current.programName, `Coaching response submitted for evaluation ${evaluationId} (${current.cn}) by ${user.name}.`, evaluationId));
    setViewingEvaluation(null);
    setSection("my-escalations");
  };

  const handleOpenCoachingReview = record => { setViewingEvaluation(record); setSection("coaching-review-detail"); };

  const handleCoachingDecision = (evaluationId, decision) => {
    const current = (data.evaluations || []).find(e => e.id === evaluationId);
    if (!current) return;
    const nowIso = new Date().toISOString();
    const nowStr = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const config = getProgramSlaConfig(data, current);
    const breach = decision.breach || null;
    let transitioned = closeActiveSlaAttempt(current, nowIso, decision.choice, breach);
    let updated;
    if (decision.choice === "Accept & Close") {
      updated = { ...transitioned, status: "Completed / Closed", updated: nowStr, closedAtIso: nowIso };
    } else {
      const historyEntry = { ...current.coachingResponse, returnedReason: decision.comment, returnedBy: user.name, returnedAt: nowStr };
      transitioned = appendStageAttempt(transitioned, SLA_STAGE_TYPES.OPS_COACHING, current.coachingResponse?.submittedBy || current.owner, nowIso, config, null, "Returned to Operations");
      updated = { ...transitioned, status: "Assigned to Operations", coachingHistory: [...(current.coachingHistory || []), historyEntry], coachingResponse: null, updated: nowStr };
    }
    upsertEvaluation(updated);
    logAudit({
      entityType: "Evaluation", entityId: evaluationId,
      action: decision.choice === "Accept & Close" ? "Accepted & Closed" : "Returned to Operations",
      details: decision.choice === "Accept & Close" ? `Closed by ${user.name}.${decision.comment ? " Comments: " + decision.comment : ""}` : `Returned to Operations by ${user.name}. Reason: ${decision.comment}`,
    });
    if (decision.choice === "Return to Operations" && current.coachingResponse?.submittedBy) {
      pushNotifications(notifyUserByName(data.users || [], current.coachingResponse.submittedBy, `Coaching for evaluation ${evaluationId} (${current.cn}) was returned by ${user.name} for revision.`, evaluationId));
    }
    setViewingEvaluation(null);
    setSection("coaching-review");
  };

  const handleBulkAcceptCoaching = evaluationIds => {
    const nowIso = new Date().toISOString();
    const nowStr = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    evaluationIds.forEach(id => {
      const current = (data.evaluations || []).find(e => e.id === id);
      if (!current) return;
      const transitioned = closeActiveSlaAttempt(current, nowIso, "Accepted & Closed (bulk)", null);
      upsertEvaluation({ ...transitioned, status: "Completed / Closed", updated: nowStr, closedAtIso: nowIso });
      logAudit({ entityType: "Evaluation", entityId: id, action: "Accepted & Closed", details: `Closed by ${user.name} (bulk action).` });
    });
  };

  const handleLogRecurrenceAction = (caseId, note) => {
    const current = (data.recurrenceCases || []).find(c => c.id === caseId);
    if (!current) return;
    const entry = { note, loggedBy: user.name, loggedAt: new Date().toISOString(), system: false };
    const nextStatus = current.status === "Open" ? "Action Logged" : current.status;
    const updated = { ...current, actionLog: [...(current.actionLog || []), entry], status: nextStatus, updatedAt: new Date().toISOString() };
    setData(prev => ({ ...prev, recurrenceCases: (prev.recurrenceCases || []).map(c => c.id === caseId ? updated : c) }));
    logAudit({ entityType: "Recurrence Case", entityId: caseId, action: "Recurrence Action Logged", details: `${current.cn}; flag ${current.code}; logged by ${user.name}: ${note}` });
    if (user.role === "Operational Lead") {
      pushNotifications(notifyProgramQALeads(data.users || [], current.programName, `Completion evidence logged by ${user.name} for recurrence case ${current.cn} / ${current.code}.`, caseId));
    }
  };

  const handleRouteRecurrenceToLeadership = caseId => {
    const current = (data.recurrenceCases || []).find(c => c.id === caseId);
    if (!current || current.status !== "Action Logged") return;
    const tier = REQUIRED_ACTION_TIERS[current.requiredActionKey];
    const nowIso = new Date().toISOString();
    const updated = { ...current, status: "Routed to Leadership", routedAt: nowIso, routedBy: user.name, routedTo: ["Operational Lead", "Program Director"], updatedAt: nowIso };
    setData(prev => ({ ...prev, recurrenceCases: (prev.recurrenceCases || []).map(c => c.id === caseId ? updated : c) }));
    logAudit({ entityType: "Recurrence Case", entityId: caseId, action: "Recurrence Case Routed to Leadership", details: `${current.cn}; flag ${current.code}; ${tier.label}; routed by ${user.name}.` });
    pushNotifications([
      ...notifyProgramOperationalLeads(data.users || [], current.programName, `${current.cn}'s recurrence case for flag ${current.code} has been routed to you — required action: ${tier.label}.`, caseId),
      ...notifyProgramDirectors(data.users || [], current.programName, `${current.cn}'s recurrence case for flag ${current.code} has been routed to Operational Leadership — required action: ${tier.label}.`, caseId),
    ]);
  };

  const handleResolveRecurrenceCase = caseId => {
    const current = (data.recurrenceCases || []).find(c => c.id === caseId);
    if (!current) return;
    const tier = REQUIRED_ACTION_TIERS[current.requiredActionKey];
    const eligible = (!tier.routingRequired && current.status === "Action Logged") || (tier.routingRequired && current.status === "Routed to Leadership");
    if (!eligible) return;
    const nowIso = new Date().toISOString();
    const updated = { ...current, status: "Resolved", resolvedAt: nowIso, resolvedBy: user.name, resolvedAtCount: current.count, updatedAt: nowIso };
    setData(prev => ({ ...prev, recurrenceCases: (prev.recurrenceCases || []).map(c => c.id === caseId ? updated : c) }));
    logAudit({ entityType: "Recurrence Case", entityId: caseId, action: "Recurrence Case Resolved", details: `${current.cn}; flag ${current.code}; verified and closed by ${user.name}.` });
    if (current.routedAt) {
      pushNotifications(notifyProgramOperationalLeads(data.users || [], current.programName, `The recurrence case for ${current.cn} / ${current.code} has been resolved and closed by ${user.name}.`, caseId));
    }
  };

  const handleDrillDown = (ids, label) => { setDrillDown({ ids, label }); setSection("report-drilldown"); };

  // V9 (Part A) — scans open evaluations for SLA deadlines that have
  // crossed into "Due Soon" or "Overdue" and notifies the responsible
  // party exactly once per stage/status transition (tracked via a
  // per-evaluation slaNotifiedFlags list so re-scans every 5 minutes
  // don't spam duplicate notifications).
  const scanSlaNotifications = useCallback(() => {
    const now = new Date(); const applications=[];
    safeArray(data.evaluations).forEach(e => {
      const a=activeSlaAttempt(e); if(!a || a.migrationBaselined || !a.deadlineIso) return;
      const cfg={timezone:a.timezoneSnapshot||DEFAULT_TIMEZONE,businessStart:a.businessStartSnapshot||"09:00",businessEnd:a.businessEndSnapshot||"18:00",workingDays:a.workingDaysSnapshot||[1,2,3,4,5]};
      const remaining=businessHoursBetween(now,a.deadlineIso,cfg); if(remaining===null) return; const overdue=remaining<0;
      const dueThreshold=a.allowanceBusinessHours===2?2:a.allowanceBusinessHours===9?4.5:9;
      const followThreshold=a.allowanceBusinessHours===2?2:9;
      const types=[]; if(!overdue && remaining<=dueThreshold) types.push("Due Soon"); if(overdue) types.push("Overdue"); if(overdue && Math.abs(remaining)>=followThreshold) types.push("Overdue Follow-up");
      types.forEach(type=>{ if(safeArray(a.notificationsSent).some(n=>n.type===type)) return;
        let recipients=[]; const msg=`${type}: ${e.id} (${e.cn}) ${a.stageType.replaceAll("_"," ")} SLA.`;
        if(a.stageType===SLA_STAGE_TYPES.QAS_SUBMISSION||a.stageType===SLA_STAGE_TYPES.QAS_REWORK) recipients=notifyUserByName(data.users||[],e.qas,msg,e.id);
        else if(a.stageType===SLA_STAGE_TYPES.OPS_COACHING) recipients=notifyUserByName(data.users||[],e.owner,msg,e.id);
        else recipients=notifyProgramQALeads(data.users||[],e.programName,msg,e.id);
        if(recipients.length) applications.push({evaluationId:e.id,attemptId:a.id,programCode:e.programCode,type,recipients});
      });
    });
    if(!applications.length)return;
    applications.forEach(x=>pushNotifications(x.recipients,x.type,"SLA Attempt",x.programCode,null,x.attemptId));
    setEvaluations(prev=>prev.map(e=>{const mine=applications.filter(x=>x.evaluationId===e.id);if(!mine.length)return e;return {...e,slaAttempts:safeArray(e.slaAttempts).map(a=>{const hits=mine.filter(x=>x.attemptId===a.id);return hits.length?{...a,notificationsSent:[...safeArray(a.notificationsSent),...hits.flatMap(h=>h.recipients.map(r=>({type:h.type,recipientUserId:r.recipientUserId,sentAtIso:new Date().toISOString(),deduplicationKey:`${a.id}:${h.type}:${r.recipientUserId}`})))]}:a;})};}));
  }, [data.evaluations, data.users]);
  useEffect(()=>{const alerts=[];safeArray(data.evaluations).forEach(e=>{const a=activeSlaAttempt(e);if(!a)return;const reason=missingOwnerReason(data,e,a);if(!reason||safeArray(a.notificationsSent).some(n=>n.type==="Missing Owner"))return;const recipients=dedupeNotifications([...notifyProgramQALeads(data.users,e.programName,`Missing owner for ${e.id} ${a.stageType.replaceAll("_"," ")}: ${reason}.`,e.id),...notifyProgramOperationalLeads(data.users,e.programName,`Missing owner for ${e.id}: ${reason}.`,e.id),...data.users.filter(u=>u.role==="Administrator"&&u.status==="Active").map(u=>makeNotification(u.id,`Missing owner for ${e.id}: ${reason}.`,e.id))],user?.id);if(recipients.length)alerts.push({e,a,recipients});});if(!alerts.length)return;alerts.forEach(x=>pushNotifications(x.recipients,"Missing Owner","SLA Attempt",x.e.programCode,user?.id,x.a.id));setEvaluations(prev=>prev.map(e=>{const hit=alerts.find(x=>x.e.id===e.id);return hit?{...e,slaAttempts:e.slaAttempts.map(a=>a.id===hit.a.id?{...a,notificationsSent:[...safeArray(a.notificationsSent),{type:"Missing Owner",sentAtIso:new Date().toISOString()}]}:a)}:e;}));},[data.users,safeArray(data.evaluations).map(e=>{const a=activeSlaAttempt(e);return a?`${e.id}:${a.id}:${a.ownershipHistory?.at(-1)?.ownerUserId||a.ownershipHistory?.at(-1)?.ownerName||"none"}`:`${e.id}:none`;}).join("|")]);
  useEffect(() => {
    scanSlaNotifications();
    const interval = setInterval(scanSlaNotifications, 5 * 60 * 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanSlaNotifications]);

  useEffect(() => {
    const { cases, changed } = reconcileRecurrenceCases(data.evaluations || [], data.flags || [], data.recurrenceCases || []);
    if (!changed) return;
    const previousIds = new Set((data.recurrenceCases || []).map(c => c.id));
    const newlyOpened = cases.filter(c => !previousIds.has(c.id));
    const reopened = cases.filter(c => {
      const prior = (data.recurrenceCases || []).find(p => p.id === c.id);
      return prior && prior.status === "Resolved" && c.status === "Open";
    });
    const tierIncreased=cases.filter(c=>{const prior=(data.recurrenceCases||[]).find(p=>p.id===c.id);return prior&&prior.requiredActionKey!==c.requiredActionKey&&c.status!=="Adjusted Below Threshold";});
    const adjusted=cases.filter(c=>{const prior=(data.recurrenceCases||[]).find(p=>p.id===c.id);return prior&&prior.status!=="Adjusted Below Threshold"&&c.status==="Adjusted Below Threshold";});
    setData(prev => ({ ...prev, recurrenceCases: cases }));
    newlyOpened.forEach(c => {
      const tier = REQUIRED_ACTION_TIERS[c.requiredActionKey];
      logAudit({ entityType: "Recurrence Case", entityId: c.id, action: "Recurrence Case Created", details: `${c.cn}; flag ${c.code}; occurrence #${c.count}; required action: ${tier.label}.` });
      pushNotifications(notifyProgramQALeads(data.users || [], c.programName, `${c.cn} has a new recurrence case for flag ${c.code} (occurrence #${c.count}) — required action: ${tier.label}.`, c.id));
    });
    reopened.forEach(c => { logAudit({ entityType:"Recurrence Case",entityId:c.id,action:"Recurrence Case Reopened",details:`${c.cn}; flag ${c.code}; reopened at occurrence #${c.count}.` }); });
    tierIncreased.forEach(c=>{const prior=(data.recurrenceCases||[]).find(p=>p.id===c.id);logAudit({entityType:"Recurrence Case",entityId:c.id,action:"Recurrence Required Action Tier Increased",details:`${prior?.requiredActionKey} to ${c.requiredActionKey}; occurrence ${c.count}.`});const notes=dedupeNotifications([...notifyProgramQALeads(data.users,c.programName,`Recurrence required action increased for ${c.cn} / ${c.code}.`,c.id),...notifyProgramOperationalLeads(data.users,c.programName,`Recurrence required action increased for ${c.cn} / ${c.code}.`,c.id),...notifyProgramDirectors(data.users,c.programName,`Recurrence required action increased for ${c.cn} / ${c.code}.`,c.id)],user?.id);pushNotifications(notes,"Recurrence Tier Increased","Recurrence Case",c.programCode,user?.id);});
    adjusted.forEach(c=>{logAudit({entityType:"Recurrence Case",entityId:c.id,action:"Recurrence Case Adjusted Below Threshold",details:`${c.cn}; flag ${c.code}; prior action preserved; corrected count ${c.count||0}.`});const notes=dedupeNotifications([...notifyProgramQALeads(data.users||[],c.programName,`${c.cn}'s recurrence case for ${c.code} was adjusted below threshold after a corrected formal version.`,c.id),...notifyProgramOperationalLeads(data.users||[],c.programName,`${c.cn}'s recurrence case for ${c.code} was adjusted below threshold.`,c.id),...notifyProgramDirectors(data.users||[],c.programName,`${c.cn}'s recurrence case for ${c.code} was adjusted below threshold.`,c.id)],user?.id);pushNotifications(notes);});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.evaluations, data.flags]);

  useEffect(() => {
    try { document.body.style.fontFamily = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'; } catch {}
  }, []);

  useEffect(() => {
    const styleId = "app-focus-visible-style";
    if (document.getElementById(styleId)) return;
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = `
      button:focus-visible, a:focus-visible, input:focus-visible,
      [role="button"]:focus-visible, [tabindex]:focus-visible {
        outline: 2px solid #1B61C9;
        outline-offset: 2px;
        border-radius: 4px;
      }
    `;
    document.head.appendChild(style);
  }, []);

  if (!user) return <ToastProvider><SignIn onSignIn={u=>{setUser(u);setSection("dashboard")}}/></ToastProvider>;

  const parentLabelFor = () => {
    if (user.role === "QAS") return "My Evaluations";
    if (user.role === "QA Lead") return "All Evaluations";
    if (user.role === "Operational Personnel") return "Completed Actions";
    if (user.role === "Operational Lead") return "Escalation Oversight";
    return "Evaluations";
  };

  const render = () => {
    if (section === "dashboard" && user.role !== "Program Director") return <Dashboard user={user} data={data} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} />;
    if (section === "users" && user.role === "Administrator") return <UserManagement items={data.users} setItems={setUsers} currentUser={user} onAudit={logAudit} programs={data.programs || []} onSoftDelete={softDeleteRecord}/>;
    if (section === "care-navigators" && user.role === "Administrator") return <CareNavigatorManagement items={data.careNavigators} setItems={setCareNavigators} programs={data.programs || []} evaluations={data.evaluations || []} onAudit={logAudit}/>;
    if (section === "programs" && user.role === "Administrator") return <ProgramManagement items={data.programs || []} setItems={setPrograms} rubrics={data.rubrics || []} flags={data.flags || []} onAudit={logAudit} onSoftDelete={softDeleteRecord}/>;
    if (section === "report-management" && user.role === "Administrator") return <ReportsManagement items={data.reports} setItems={setReports} onAudit={logAudit} reportDefinitions={data.reportDefinitions || []} setReportDefinitions={setReportDefinitions} programs={data.programs || []} evaluations={data.evaluations || []} rubrics={data.rubrics || []}/>;
    if (section === "flags" && user.role === "Administrator") return <FlagManagement items={data.flags || []} setItems={setFlags} rubrics={data.rubrics || []} programs={data.programs || []} evaluations={data.evaluations || []} onAudit={logAudit}/>;
    if (section === "rubrics" && user.role === "Administrator") return <RubricManagement items={data.rubrics} setItems={setRubrics} onAudit={logAudit}/>;
    if (section === "audit" && user.role === "Administrator") return <AdminAuditHistoryView auditEvents={data.auditEvents || []}/>;

    if (PROGRAM_SCOPED_ROLES.includes(user.role) && (user.programs || []).length === 0) {
      return <NoProgramAssignedState/>;
    }

    if (section === "new-evaluation" && user.role === "QAS") {
      return <NewEvaluationForm user={user} programs={data.programs || []} rubrics={data.rubrics || []} flags={data.flags || []} careNavigators={data.careNavigators || []} existingDraft={editingDraft} onSave={handleSaveDraft} onEncounterStart={handleEncounterStart} onAllocateId={allocateNewEvaluationId} onSubmit={handleSubmitEvaluation} onCancel={() => { setEditingDraft(null); setSection("my-evaluations"); }}/>;
    }
    if (section === "my-evaluations" && user.role === "QAS") {
      const mine = (data.evaluations || []).filter(e => e.qasId === user.id || e.qas === user.name);
      return <MyEvaluationsView evaluations={mine} onOpen={record => (record.status === "Open / Draft" || record.status === "Returned to QAS for Rework") ? handleOpenDraft(record) : handleViewEvaluation(record)} onDelete={handleDeleteDraft}/>;
    }
    if (section === "view-evaluation") {
      return <ReadOnlyEvaluation record={viewingEvaluation} user={user} breachCategories={data.breachCategories||[]} data={data} onAdminReopen={handleAdminReopen} onReassign={handleReassign} onEncounterCorrect={handleEncounterCorrect} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} parentLabel={parentLabelFor()} onBack={() => { setViewingEvaluation(null); setSection(user.role === "QAS" ? "my-evaluations" : "dashboard"); }}/>;
    }
    if (section === "report-drilldown") {
      const matched = (data.evaluations || []).filter(e => (drillDown?.ids || []).includes(e.id));
      return <ReportDrillDownView groupLabel={drillDown?.label} evaluations={matched} onOpen={handleViewEvaluation} onBack={() => { setDrillDown(null); setSection(user.role === "Administrator" ? "report-management" : "reports"); }}/>;
    }

    if (section === "qa-review" && user.role === "QA Lead") {
      return <QAReviewQueue user={user} evaluations={data.evaluations || []} programs={data.programs || []} users={data.users || []} onOpen={handleOpenReviewDetail} onBulkAssign={handleBulkAssign} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} />;
    }
    if (section === "qa-review-detail" && user.role === "QA Lead") {
      const evalRecord = viewingEvaluation;
      const programMatch = (data.programs || []).find(p => p.code === evalRecord?.programCode);
      const opsForProgram = (data.users || []).filter(u => u.role === "Operational Personnel" && u.status === "Active" && programMatch && (u.programs || []).includes(programMatch.name));
      return <QAReviewDetail evaluation={evalRecord} operationalPersonnel={opsForProgram} breachCategories={data.breachCategories||[]} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} onBack={() => { setViewingEvaluation(null); setSection("qa-review"); }} onDecision={handleQAReviewDecision}/>;
    }
    if (section === "all-evaluations" && user.role === "QA Lead") {
      return <AllEvaluationsView user={user} evaluations={data.evaluations || []} programs={data.programs || []} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} onOpen={handleViewEvaluation}/>;
    }
    if (section === "coaching-review" && user.role === "QA Lead") {
      return <CoachingReviewQueue user={user} evaluations={data.evaluations || []} programs={data.programs || []} onOpen={handleOpenCoachingReview} onBulkAccept={handleBulkAcceptCoaching}/>;
    }
    if (section === "coaching-review-detail" && user.role === "QA Lead") {
      return <CoachingReviewDetail evaluation={viewingEvaluation} breachCategories={data.breachCategories||[]} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} onBack={() => { setViewingEvaluation(null); setSection("coaching-review"); }} onDecision={handleCoachingDecision}/>;
    }
    if (section === "escalations" && user.role === "QA Lead") {
      return <QALeadEscalationsView user={user} evaluations={data.evaluations || []} programs={data.programs || []} onOpen={handleViewEvaluation}/>;
    }
    if (section === "recurrence" && user.role === "QA Lead") {
      return <FlagRecurrenceView user={user} recurrenceCases={data.recurrenceCases || []} evaluations={data.evaluations || []} onOpen={handleViewEvaluation} onLogAction={handleLogRecurrenceAction} onRouteToLeadership={handleRouteRecurrenceToLeadership} onResolveCase={handleResolveRecurrenceCase}/>;
    }
    if (section === "audit" && user.role === "QA Lead") {
      return <QALeadAuditHistoryView user={user} auditEvents={data.auditEvents || []} evaluations={data.evaluations || []}/>;
    }
    if (section === "reports" && user.role === "QA Lead") {
      return <QALeadReportsView user={user} evaluations={data.evaluations || []} rubrics={data.rubrics || []} reportDefinitions={data.reportDefinitions || []} recurrenceCases={data.recurrenceCases || []} onDrillDown={handleDrillDown}/>;
    }

    if (section === "my-escalations" && user.role === "Operational Personnel") {
      return <MyEscalationsView user={user} evaluations={data.evaluations || []} onOpen={handleOpenCoaching}/>;
    }
    if (section === "coaching-response" && user.role === "Operational Personnel") {
      return <CoachingResponseForm user={user} evaluation={viewingEvaluation} breachCategories={data.breachCategories||[]} timezone={data.settings?.timezone || DEFAULT_TIMEZONE} onSaveDraft={handleSaveCoachingDraft} onSubmit={handleSubmitCoaching} onBack={() => { setViewingEvaluation(null); setSection("my-escalations"); }}/>;
    }
    if (section === "completed-actions" && user.role === "Operational Personnel") {
      return <CompletedActionsView user={user} evaluations={data.evaluations || []} onOpen={handleViewEvaluation}/>;
    }

    if (section === "oversight" && user.role === "Operational Lead") {
      return <EscalationOversightView user={user} evaluations={data.evaluations || []} users={data.users || []} programs={data.programs || []} onOpen={handleViewEvaluation}/>;
    }
    if (section === "corrective-actions" && user.role === "Operational Lead") {
      return <CorrectiveActionsView user={user} evaluations={data.evaluations || []} users={data.users || []} onOpen={handleViewEvaluation}/>;
    }
    if (section === "recurrence-cases" && user.role === "Operational Lead") {
      return <OperationalLeadRecurrenceView user={user} recurrenceCases={data.recurrenceCases || []} onLogAction={handleLogRecurrenceAction}/>;
    }
    if (section === "reports" && user.role === "Operational Lead") {
      return <OperationalLeadReportsView user={user} evaluations={data.evaluations || []} users={data.users || []} reportDefinitions={data.reportDefinitions || []} recurrenceCases={data.recurrenceCases || []} onDrillDown={handleDrillDown}/>;
    }
    if (section === "dashboard" && user.role === "Program Director") {
      return <ProgramDirectorDashboard user={user} evaluations={data.evaluations || []} rubrics={data.rubrics || []} careNavigators={data.careNavigators || []} flags={data.flags || []} timezone={data.settings?.timezone || DEFAULT_TIMEZONE}/>;
    }
    if (section === "performance" && user.role === "Program Director") {
      return <ProgramDirectorPerformance user={user} evaluations={data.evaluations || []} rubrics={data.rubrics || []} careNavigators={data.careNavigators || []}/>;
    }
    if (section === "reports" && user.role === "Program Director") {
      return <ProgramDirectorReportsView user={user} evaluations={data.evaluations || []} rubrics={data.rubrics || []} reportDefinitions={data.reportDefinitions || []} onDrillDown={handleDrillDown}/>;
    }
    if (section === "sla-settings" && ["Administrator","Program Director","QA Lead","Operational Lead"].includes(user.role)) {
      return <V101GovernanceView user={user} data={data} setData={setData} onAudit={logAudit}/>;
    }
    if (section === "breach-categories" && ["Administrator","Program Director"].includes(user.role)) return <BreachCategoryManagement user={user} data={data} setData={setData} onAudit={logAudit}/>;
    if (section === "unknown-sla" && user.role === "Administrator") { return <UnknownSlaQueue data={data} onCorrect={(r,correction)=>{setData(prev=>correctUnknownAttempt(r.evaluationId,r.id,correction,user,prev));logAudit({entityType:"SLA Attempt",entityId:r.id,action:"Unknown SLA Corrected",details:`${r.evaluationId} ${r.stageType}; start ${r.startedAtIso||"missing"} to ${correction.startedAtIso}; ${correction.reason}`});}}/>; }
    if (section === "sla-reports" && ["Administrator","QA Lead","Operational Lead","Program Director"].includes(user.role)) { return <SlaComplianceView user={user} data={data} onAudit={logAudit}/>; }
    if (section === "notifications") {
      return <NotificationsPage user={user} notifications={data.notifications || []} onMarkRead={markNotificationRead} onMarkAllRead={markAllNotificationsRead}/>;
    }
    if (section === "recently-deleted" && user.role === "Administrator") {
      return <RecentlyDeletedView badgeLabel="Administrator module" subtitle="Recover draft evaluations, application users and programs deleted within the last 7 days across the entire application." deletedRecords={data.deletedRecords || []} onRestore={restoreDeletedRecord}/>;
    }
    if (section === "recently-deleted" && user.role === "QAS") {
      const mine = (data.deletedRecords || []).filter(d => d.type === "Evaluation" && (d.snapshot?.qasId === user.id || d.snapshot?.qas === user.name));
      return <RecentlyDeletedView badgeLabel="QAS workspace" subtitle="Recover your own deleted draft evaluations within 7 days of deletion." deletedRecords={mine} onRestore={restoreDeletedRecord}/>;
    }

    const title = (navigation[user.role]||[]).find(([id])=>id===section)?.[1] || "Workspace";
    return <Placeholder title={title}/>;
  };

  return <ToastProvider>
    <AppShell user={user} section={section} setSection={navigateTo} onSignOut={async()=>{try{await apiLogout();}catch{}setUser(null);setServerReady(false);setSection("dashboard")}} notifications={data.notifications || []} onMarkNotificationRead={markNotificationRead} onMarkAllNotificationsRead={markAllNotificationsRead} onOpenSearch={() => setPaletteOpen(true)}>{render()}</AppShell>
    <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} user={user} data={data} roleNav={roleNav} onNavigate={navigateTo} onOpenEvaluation={handleViewEvaluation}/>
  </ToastProvider>;
}
function MyEscalationsView({ user, evaluations = [], timezone, onOpen }) {
  const mine = evaluations.filter(e => e.status === "Assigned to Operations" && e.owner === user.name);
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Operational Personnel workspace</Badge><h2 className="mt-2 text-xl font-bold">My Escalations</h2><p className="mt-1 text-sm text-slate-500">Evaluations assigned to you by QA Lead for coaching follow-up.</p></div>
    {mine.length === 0 ? <Card className={`border-dashed border-slate-300 bg-white/80 ${RADIUS.card}`}><CardContent className="p-8 text-center text-slate-500">No escalations currently assigned to you.</CardContent></Card> : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {mine.map(e => <Card key={e.id} className={SURFACE}><CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{e.programName || e.programCode}</Badge><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge><ClassificationBadge classification={e.scoreClassification}/></div>
            <h3 className="mt-2 text-base font-bold">{e.id} {MIDDOT} {e.cn}</h3>
            <p className="mt-1 text-sm text-slate-500">Score: {e.score}% {MIDDOT} MRN: {e.mrn || EMDASH}</p>
          </div>
          <Button size="sm" onClick={() => onOpen(e)}>Open</Button>
        </div>
        {e.reviewComments && <div className={`mt-3 bg-[#FF9500]/10 p-3 ${RADIUS.panel}`}><p className="text-xs font-semibold uppercase text-[#B85E00]">QA Lead Instructions</p><p className="mt-1 text-sm text-[#8A5200]">{e.reviewComments}</p></div>}
      </CardContent></Card>)}
    </div>}
  </div>;
}

function CoachingResponseForm({ user, evaluation, timezone, breachCategories=[], onSaveDraft, onSubmit, onBack }) {
  const existing = evaluation?.coachingResponse || {};
  const [notes, setNotes] = useState(existing.notes || "");
  const [correctiveAction, setCorrectiveAction] = useState(existing.correctiveAction || "");
  const [expectedImprovement, setExpectedImprovement] = useState(existing.expectedImprovement || "");
  const [message, setMessage] = useState("");
  const [breach,setBreach]=useState({categoryId:"",categoryLabel:"",explanation:"",otherReason:""});

  if (!evaluation) return <Placeholder title="Evaluation not found"/>;

  const buildResponse = status => ({
    notes,
    correctiveAction,
    expectedImprovement,
    status,
    submittedBy: user.name,
    submittedAt: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }), breach,
  });

  const handleSaveDraft = () => { onSaveDraft(evaluation.id, buildResponse("Draft")); };
  const handleSubmit = () => {
    if (!notes.trim() || !correctiveAction.trim()) { setMessage("Coaching notes and corrective action are required before submitting."); return; }
    if(getSlaInfo(evaluation,timezone)?.status==="Overdue"){const b=validateBreachDetails(breach);if(b){setMessage(b);return;}}
    onSubmit(evaluation.id, buildResponse("Submitted"));
  };

  return <div className={SPACE.sectionGap}>
    <Breadcrumbs items={[{ label: "My Escalations", onClick: onBack }, { label: evaluation.id }]}/>
    <div className="flex items-center justify-between">
      <div><Badge variant="outline" className={statusStyle(evaluation.status)}>{evaluation.status}</Badge><h2 className="mt-2 text-xl font-bold">Coaching Response {MIDDOT} {evaluation.id}</h2></div>
      <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft size={15}/> Back to My Escalations</Button>
    </div>

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-5 lg:order-1">
        <Card className={`${SURFACE} ring-2 ring-[#FF9500]/20 max-w-2xl`}><CardHeader className="pb-2"><CardTitle className="text-base">Coaching Response</CardTitle></CardHeader><CardContent className="space-y-4">
          <div><Label>Coaching notes</Label><Input className="mt-1.5" value={notes} onChange={e=>setNotes(e.target.value)} placeholder="What was discussed with the Care Navigator"/></div>
          <div><Label>Corrective action</Label><Input className="mt-1.5" value={correctiveAction} onChange={e=>setCorrectiveAction(e.target.value)} placeholder="Corrective action taken or planned"/></div>
          <div><Label>Expected improvement (optional)</Label><Input className="mt-1.5" value={expectedImprovement} onChange={e=>setExpectedImprovement(e.target.value)} placeholder="Expected outcome and follow-up timing"/></div>
          {getSlaInfo(evaluation,timezone)?.status==="Overdue"&&<BreachCompletionFields evaluation={evaluation} categories={breachCategories} value={breach} onChange={setBreach}/>}
          {existing.status === "Draft" && <p className="text-xs font-medium text-[#B85E00]">This coaching response was previously saved as a draft.</p>}
          {message && <div role="alert" aria-live="assertive" className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3 text-sm text-[#D70015] ${RADIUS.panel}`}>{message}</div>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={handleSaveDraft}><Save size={15}/> Save Draft</Button>
            <Button className="bg-[#FF9500] hover:bg-[#CC7A00]" onClick={handleSubmit}><SendHorizonal size={15}/> Submit Coaching Response</Button>
          </div>
        </CardContent></Card>
      </div>
      <div className="space-y-5 lg:sticky lg:top-20 lg:order-2 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
       <EvaluationSummary record={evaluation} compact timezone={timezone}/>
        {(evaluation.coachingHistory || []).length > 0 && <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Previous Coaching Attempts</CardTitle></CardHeader><CardContent className="space-y-3">
          {(evaluation.coachingHistory || []).map((h, idx) => <div key={idx} className={`border border-slate-200 bg-slate-50 p-3.5 ${RADIUS.panel}`}>
            <div className="flex items-center justify-between"><p className="text-xs font-semibold uppercase text-slate-500">Attempt {idx + 1} {MIDDOT} Submitted by {h.submittedBy} on {h.submittedAt}</p><Badge variant="outline" className="border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#D70015]">Returned</Badge></div>
            <p className="mt-2 text-sm"><strong>Notes:</strong> {h.notes}</p>
            <p className="mt-1 text-sm"><strong>Corrective Action:</strong> {h.correctiveAction}</p>
            {h.expectedImprovement && <p className="mt-1 text-sm"><strong>Expected Improvement:</strong> {h.expectedImprovement}</p>}
            <div className={`mt-3 bg-[#FF3B30]/10 p-2.5 text-sm text-[#D70015] ${RADIUS.panel}`}><strong>QA Lead return reason:</strong> {h.returnedReason} <span className="text-xs text-[#D70015]/80">{EMDASH} {h.returnedBy}, {h.returnedAt}</span></div>
          </div>)}
        </CardContent></Card>}
      </div>
    </div>
  </div>;
}

function CoachingReviewQueue({ user, evaluations = [], programs = [], timezone, onOpen, onBulkAccept }) {
  const [programFilter, setProgramFilter] = useState("All");
  const [selected, setSelected] = useState(new Set());
  const { pushToast } = useToast();
  const programName = code => programs.find(p => p.code === code)?.name || code || EMDASH;
  const myProgramCodes = programs.filter(p => (user.programs || []).includes(p.name)).map(p => p.code);
  const queue = evaluations.filter(e => e.status === "Coaching Delivered by Ops" && myProgramCodes.includes(e.programCode));
  const filtered = programFilter === "All" ? queue : queue.filter(e => e.programCode === programFilter);

  const bulkAcceptClose = () => {
    const ids = filtered.filter(e => selected.has(e.id)&&getSlaInfo(e,timezone)?.status!=="Overdue").map(e=>e.id);
    if (!ids.length) return;
    onBulkAccept(ids);
    pushToast(`${ids.length} coaching response${ids.length === 1 ? "" : "s"} accepted and closed.`, "success");
    setSelected(new Set());
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Coaching Review</h2><p className="mt-1 text-sm text-slate-500">Coaching responses submitted by Operations, awaiting your decision.</p></div>
      {myProgramCodes.length > 1 && <Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 w-full bg-white lg:w-56"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramCodes.map(code => <SelectItem key={code} value={code}>{programName(code)}</SelectItem>)}</SelectContent></Select>}
    </div>
    <BulkActionBar count={selected.size} onClear={() => setSelected(new Set())} actions={[
      { key: "bulk-accept", label: "Accept & Close", icon: CheckCircle2, className: "bg-[#34C759] hover:bg-[#28A745] text-white border-0", onClick: bulkAcceptClose },
    ]}/>
    <DataTable
      selectable
      selectedIds={selected}
      onSelectionChange={setSelected}
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programCode", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "deadline", label: "Deadline" },
        { key: "submittedBy", label: "Submitted By", sortable: true },
        { key: "updated", label: "Submitted", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={filtered.map(e => ({ ...e, submittedBy: e.coachingResponse?.submittedBy || e.owner }))}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage="No coaching responses awaiting review for the selected program."
      renderRow={(e, { checkboxCell }) => <tr key={e.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#5856D6]/5">
        {checkboxCell}
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
        <td className="px-3 py-1.5"><Badge variant="outline">{programName(e.programCode)}</Badge></td>
        <td className="px-3 py-1.5">{e.cn}</td>
        <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
        <td className="px-3 py-1.5"><SlaBadge evaluation={e} timezone={timezone}/></td>
        <td className="px-3 py-1.5">{e.submittedBy}</td>
        <td className="px-3 py-1.5">{e.coachingResponse?.submittedAt || e.updated}</td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" onClick={() => onOpen(e)}>Review</Button></td>
      </tr>}
    />
  </div>;
}

function CoachingReviewDetail({ evaluation, timezone, breachCategories=[], onBack, onDecision }) {
  const [choice, setChoice] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [breach,setBreach]=useState({categoryId:"",categoryLabel:"",explanation:"",otherReason:""});

  if (!evaluation) return <Placeholder title="Evaluation not found"/>;
  const cr = evaluation.coachingResponse || {};
  const slaInfo = getSlaInfo(evaluation, timezone);
  const isOverdue = slaInfo?.status === "Overdue";

  const submit = () => {
    if (!choice) return setError("Select Accept & Close or Return to Operations before continuing.");
    if (choice === "Return to Operations" && !comment.trim()) return setError("Provide a reason for returning this coaching response to Operations.");
    if (choice === "Accept & Close" && isOverdue && !comment.trim()) return setError("A closing comment is required to justify closing this evaluation while its SLA deadline is overdue.");
    if(isOverdue){const b=validateBreachDetails(breach);if(b)return setError(b);}
    onDecision(evaluation.id, { choice, comment, breach:isOverdue?breach:null });
  };

  return <div className={SPACE.sectionGap}>
    <Breadcrumbs items={[{ label: "Coaching Review", onClick: onBack }, { label: evaluation.id }]}/>
    <div className="flex items-center justify-between">
      <div><Badge variant="outline" className={statusStyle(evaluation.status)}>{evaluation.status}</Badge><h2 className="mt-2 text-xl font-bold">Coaching Review {MIDDOT} {evaluation.id}</h2></div>
      <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft size={15}/> Back to Queue</Button>
    </div>

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-5 lg:order-1">
        <Card className={`${SURFACE} ring-2 ring-[#5856D6]/20 max-w-2xl`}><CardHeader className="pb-2"><CardTitle className="text-base">QA Lead Decision</CardTitle></CardHeader><CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" onClick={()=>{setChoice("Accept & Close"); setError("");}} className={`${RADIUS.panel} border p-4 text-left transition ${choice==="Accept & Close" ? "border-[#34C759] bg-[#34C759]/10 ring-2 ring-[#34C759]/20" : "border-slate-200 hover:border-[#34C759]/50"}`}>
              <div className="flex items-center gap-2 font-semibold text-[#1F8B3B]"><CheckCircle2 size={17}/> Accept & Close</div>
              <p className="mt-1 text-sm text-slate-500">Coaching is sufficient. Close this evaluation.</p>
            </button>
            <button type="button" onClick={()=>{setChoice("Return to Operations"); setError("");}} className={`${RADIUS.panel} border p-4 text-left transition ${choice==="Return to Operations" ? "border-[#FF9500] bg-[#FF9500]/10 ring-2 ring-[#FF9500]/20" : "border-slate-200 hover:border-[#FF9500]/50"}`}>
              <div className="flex items-center gap-2 font-semibold text-[#B85E00]"><Repeat2 size={17}/> Return to Operations</div>
              <p className="mt-1 text-sm text-slate-500">Coaching needs more work. Send back for revision.</p>
            </button>
          </div>
          {isOverdue && <div className={`flex items-center gap-3 border p-3.5 ${RADIUS.panel} border-[#FF3B30]/30 bg-[#FF3B30]/10`}><Clock3 size={17} className="text-[#D70015]"/><p className="text-sm">This evaluation's SLA deadline ({slaInfo.stageLabel}) is <strong>overdue</strong> {EMDASH} closing it now will require a justification comment.</p></div>}
          {isOverdue&&<BreachCompletionFields evaluation={evaluation} categories={breachCategories} value={breach} onChange={setBreach}/>}
          <div><Label>{choice === "Return to Operations" ? "Reason for return (required)" : choice === "Accept & Close" && isOverdue ? `Closing comment (required ${EMDASH} overdue SLA)` : "Closing comment (optional)"}</Label><Input className="mt-1.5" value={comment} onChange={e=>setComment(e.target.value)} placeholder={choice === "Return to Operations" ? "Explain what is missing or needs revision" : choice === "Accept & Close" && isOverdue ? "Explain why this evaluation is being closed despite its overdue SLA" : "Optional notes for the record"}/></div>
          {error && <div role="alert" aria-live="assertive" className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3 text-sm text-[#D70015] ${RADIUS.panel}`}>{error}</div>}
          <div className="flex justify-end"><Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={submit}><SendHorizonal size={15}/> Confirm Decision</Button></div>
        </CardContent></Card>
      </div>
      <div className="space-y-5 lg:sticky lg:top-20 lg:order-2 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
        <EvaluationSummary record={evaluation} compact timezone={timezone}/>
        <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Coaching Response from Operations</CardTitle></CardHeader><CardContent className="space-y-2.5">
          <p className="text-xs font-semibold uppercase text-slate-500">Submitted by {cr.submittedBy} on {cr.submittedAt}</p>
          <p className="text-sm"><strong>Notes:</strong> {cr.notes}</p>
          <p className="text-sm"><strong>Corrective Action:</strong> {cr.correctiveAction}</p>
          {cr.expectedImprovement && <p className="text-sm"><strong>Expected Improvement:</strong> {cr.expectedImprovement}</p>}
        </CardContent></Card>
        {(evaluation.coachingHistory || []).length > 0 && <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Previous Coaching Attempts</CardTitle></CardHeader><CardContent className="space-y-2.5">
          {(evaluation.coachingHistory || []).map((h, idx) => <div key={idx} className={`border border-slate-200 bg-slate-50 p-3.5 text-sm ${RADIUS.panel}`}>
            <p className="font-semibold">Attempt {idx + 1} {MIDDOT} {h.submittedBy}, {h.submittedAt}</p>
            <p className="mt-1">{h.notes}</p>
            <p className="mt-2 text-[#D70015]"><strong>Returned:</strong> {h.returnedReason}</p>
          </div>)}
        </CardContent></Card>}
      </div>
    </div>
  </div>;
}

function CompletedActionsView({ user, evaluations = [], onOpen }) {
  const mine = evaluations.filter(e =>
    (e.coachingResponse?.submittedBy === user.name || e.owner === user.name) &&
    (e.status === "Coaching Delivered by Ops" || (e.status === "Completed / Closed" && e.coachingResponse))
  );
  const awaiting = mine.filter(e => e.status === "Coaching Delivered by Ops");
  const closed = mine.filter(e => e.status === "Completed / Closed");

  const columns = [
    { key: "id", label: "Evaluation", sortable: true },
    { key: "cn", label: "Care Navigator", sortable: true },
    { key: "status", label: "Status", sortable: true },
    { key: "updated", label: "Submitted", sortable: true },
    { key: "action", label: "Action", className: "text-right" },
  ];
  const renderRow = e => <tr key={e.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#1B61C9]/5">
    <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
    <td className="px-3 py-1.5">{e.cn}</td>
    <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge></td>
    <td className="px-3 py-1.5">{e.coachingResponse?.submittedAt || e.updated}</td>
    <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" onClick={() => onOpen(e)}>View</Button></td>
  </tr>;

  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Operational Personnel workspace</Badge><h2 className="mt-2 text-xl font-bold">Completed Actions</h2><p className="mt-1 text-sm text-slate-500">Coaching you have submitted, split by review status.</p></div>
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Awaiting QA Lead Review</CardTitle></CardHeader><CardContent><DataTable columns={columns} rows={awaiting} pageSize={5} emptyMessage="Nothing currently awaiting QA Lead review." renderRow={renderRow}/></CardContent></Card>
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Closed</CardTitle></CardHeader><CardContent><DataTable columns={columns} rows={closed} pageSize={5} emptyMessage="No closed actions yet." renderRow={renderRow}/></CardContent></Card>
  </div>;
}

function QALeadEscalationsView({ user, evaluations = [], programs = [], timezone, onOpen }) {
  const [statusFilter, setStatusFilter] = useState("All");
  const [programFilter, setProgramFilter] = useState("All");
  const programName = code => programs.find(p => p.code === code)?.name || code || EMDASH;
  const myPrograms = user.programs || [];
  const myProgramRecords = programs.filter(p => myPrograms.includes(p.name));

  const scoped = scopeEvaluationsToUser(evaluations, user).filter(e => e.reviewDecision === "Assigned to Operations");
  const filtered = scoped.filter(e => (statusFilter === "All" || e.status === statusFilter) && (programFilter === "All" || e.programCode === programFilter));
  const statuses = ["All", "Assigned to Operations", "Coaching Delivered by Ops", "Completed / Closed"];

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge>
        <h2 className="mt-2 text-xl font-bold">Escalations</h2>
        <p className="mt-1 text-sm text-slate-500">Oversight and history of every evaluation ever assigned to Operations, across your program(s).</p>
      </div>
      <div className="grid w-full grid-cols-2 gap-2 lg:w-96">
        <Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{statuses.map(s => <SelectItem key={s} value={s}>{s === "All" ? "All statuses" : s}</SelectItem>)}</SelectContent></Select>
        {myProgramRecords.length > 1 && <Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramRecords.map(p => <SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select>}
      </div>
    </div>

    <div className="grid gap-4 md:grid-cols-3">
      <MetricCard label="Total escalations" value={scoped.length} icon={AlertTriangle} tone="amber"/>
      <MetricCard label="Active (Ops/Coaching)" value={scoped.filter(e=>e.status==="Assigned to Operations"||e.status==="Coaching Delivered by Ops").length} icon={Clock3}/>
      <MetricCard label="Closed" value={scoped.filter(e=>e.status==="Completed / Closed").length} icon={CheckCircle2} tone="green"/>
    </div>

    <DataTable
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programName", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "deadline", label: "Deadline" },
        { key: "assignedTo", label: "Assigned To", sortable: true },
        { key: "status", label: "Status", sortable: true },
        { key: "updated", label: "Updated", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={filtered.map(e => ({ ...e, assignedTo: e.assignedTo || e.owner }))}
      pageSize={10}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage="No escalations match the selected filters."
      renderRow={e => <tr key={e.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#FF9500]/5">
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
        <td className="px-3 py-1.5"><Badge variant="outline">{e.programName || programName(e.programCode)}</Badge></td>
        <td className="px-3 py-1.5">{e.cn}</td>
        <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
        <td className="px-3 py-1.5"><SlaBadge evaluation={e} timezone={timezone}/></td>
        <td className="px-3 py-1.5">{e.assignedTo}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge></td>
        <td className="px-3 py-1.5">{e.updated}</td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" onClick={() => onOpen(e)}>View</Button></td>
      </tr>}
    />
  </div>;
}
function deriveFlagOccurrenceGroups(evaluations, flags = [], options = {}) {
  const scoped = evaluations.filter(e => e.status !== "Open / Draft" && e.status !== "Returned to QAS for Rework").map(latestFormalSnapshot);
  const groups = {};
  scoped.forEach(e => {
    const allFlags = [
      ...(e.redFlags || []).map(f => ({ ...f, kind: f.typeSnapshot || "Red Flag" })),
      ...(e.criticalFlags || []).map(f => ({ ...f, kind: f.typeSnapshot || "Critical Failure" })),
    ];
    allFlags.forEach(f => {
      const key = recurrenceIdentityFor(e,f);
      if (!groups[key]) groups[key] = { identityKey:key, cnId:e.cnId||null, cn: e.cn, code: f.code, name: f.name, kind: f.kind, programCode:e.programCode, programName: e.programName, evaluations: [] };
      groups[key].evaluations.push(e);
      groups[key].programName = e.programName || groups[key].programName;
    });
  });
  return Object.values(groups).map(g => {
    const sortedEvals = [...g.evaluations].sort((a, b) => {
      const da = parseEvalDate(a.updated), db = parseEvalDate(b.updated);
      if (da && db && da.getTime() !== db.getTime()) return db - da;
      if (da && !db) return -1;
      if (!da && db) return 1;
      return String(b.id || "").localeCompare(String(a.id || ""));
    });
    const latestFlagEntry = (() => {
      for (const e of sortedEvals) {
        const match = [...(e.redFlags || []), ...(e.criticalFlags || [])].find(f => f.code === g.code);
        if (match) return match;
      }
      return null;
    })();
    const flagDef = flags.find(f => f.code === g.code);
    const severity = latestFlagEntry?.severitySnapshot || flagDef?.severity || null;
    const count = g.evaluations.length;
    const latestVersionNumber = sortedEvals.reduce((max, e) => Math.max(max, safeArray(e.versions).length, Number(e.currentVersionNumber) || 0), 0);
    return { ...g, count, severity, requiredAction: requiredActionFor(count, severity), latestVersionNumber, evaluationIds: g.evaluations.map(e => e.id) };
  }).filter(g => options.includeBelowThreshold || g.requiredAction).sort((a, b) => b.count - a.count);
}

function deriveFlagRecurrence(evaluations, myPrograms, flags = []) {
  return deriveFlagOccurrenceGroups(evaluations, flags).filter(g => myPrograms.includes(g.programName));
}

function reconcileRecurrenceCases(evaluations, flags, existingCases = []) {
  const groups = deriveFlagOccurrenceGroups(evaluations, flags);
  const allGroups = deriveFlagOccurrenceGroups(evaluations, flags, { includeBelowThreshold: true });
  const allByKey = new Map(allGroups.map(g => [g.identityKey, g]));
  const existingByKey = new Map(existingCases.map(c => [c.identityKey || `${c.programCode||c.programName||"UNKNOWN"}__${c.cnId?`id:${c.cnId}`:`name:${String(c.cn||"").trim().toLowerCase()}`}__${c.code}`, c]));
  const activeKeys=new Set(groups.map(g=>g.identityKey));
  const adjustedKeyFor=c=>c.identityKey||`${c.programCode||c.programName||"UNKNOWN"}__${c.cnId?`id:${c.cnId}`:`name:${String(c.cn||"").trim().toLowerCase()}`}__${c.code}`;
  const adjusted=existingCases.filter(c=>!activeKeys.has(adjustedKeyFor(c))).map(c=>{
    const residual=allByKey.get(adjustedKeyFor(c));
    const correctedCount=residual?residual.count:0;
    const correctedVersionNumber=residual?residual.latestVersionNumber||null:null;
    const correctedEvaluationIds=residual?residual.evaluationIds:[];
    const correctionReason=`Corrected authoritative version reduced active recurrence from ${c.count} to ${correctedCount}, below the required-action threshold.`;
    if(c.status==="Adjusted Below Threshold"&&c.correctedCount===correctedCount&&c.correctedVersionNumber===correctedVersionNumber)return c;
    const atIso=new Date().toISOString();
    return {...c,status:"Adjusted Below Threshold",previousCount:c.count,correctedCount,previousRequiredActionKey:c.requiredActionKey,correctedVersionNumber,correctedEvaluationIds,correctionReason,adjustedAt:atIso,adjustmentHistory:[...safeArray(c.adjustmentHistory),{atIso,previousCount:c.count,correctedCount,previousRequiredActionKey:c.requiredActionKey,correctedVersionNumber,reason:correctionReason}],updatedAt:atIso};
  });
  const nextCases = [...groups.map(g => {
    const key = g.identityKey;
    const existing = existingByKey.get(key);
    if (!existing) {
      return {
        id: `RC-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        identityKey:key, cnId:g.cnId, cn: g.cn, code: g.code, name: g.name, kind: g.kind, programCode:g.programCode, programName: g.programName,
        severity: g.severity, count: g.count, requiredActionKey: g.requiredAction.key, evaluationIds: g.evaluationIds,
        status: "Open", actionLog: [], routedAt: null, routedBy: null, routedTo: [],
        resolvedAt: null, resolvedBy: null, resolvedAtCount: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
    }
    const reopening = existing.status === "Resolved" && g.count > (existing.resolvedAtCount ?? existing.count);
    if (reopening) {
      return {
        ...existing, severity: g.severity, count: g.count, requiredActionKey: g.requiredAction.key, evaluationIds: g.evaluationIds,
        status: "Open",
        actionLog: [...(existing.actionLog || []), { note: `Reopened automatically — a new occurrence (#${g.count}) was recorded after this case had been resolved.`, loggedBy: "System", loggedAt: new Date().toISOString(), system: true }],
        updatedAt: new Date().toISOString(),
      };
    }
    if (existing.count === g.count && existing.severity === g.severity && existing.requiredActionKey === g.requiredAction.key) return existing;
    return { ...existing, severity: g.severity, count: g.count, requiredActionKey: g.requiredAction.key, evaluationIds: g.evaluationIds, updatedAt: new Date().toISOString() };
  }),...adjusted];
  return { cases: nextCases, changed: JSON.stringify(nextCases) !== JSON.stringify(existingCases) };
}

function FlagRecurrenceView({ user, recurrenceCases = [], evaluations = [], onOpen, onLogAction, onRouteToLeadership, onResolveCase }) {
  const [expandedKey, setExpandedKey] = useState(null);
  const [actionModal, setActionModal] = useState(null);
  const [actionNote, setActionNote] = useState("");
  const myPrograms = user.programs || [];
  const cases = recurrenceCases.filter(c => myPrograms.includes(c.programName)).sort((a, b) => b.count - a.count);

  const openLogAction = c => { setActionModal(c); setActionNote(""); };
  const confirmLogAction = () => {
    if (!actionModal || !actionNote.trim()) return;
    onLogAction(actionModal.id, actionNote.trim());
    setActionModal(null);
  };

  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Flag Recurrence</h2><p className="mt-1 text-sm text-slate-500">Care Navigators repeatedly triggering the same flag across your program(s), with the required action for each occurrence tier. Crossing a threshold never creates a new flag on an evaluation — it only ever surfaces here as a Recurrence Case.</p></div>

    {cases.length === 0 ? <Card className={`border-dashed border-slate-300 bg-white/80 ${RADIUS.card}`}><CardContent className="p-8 text-center text-slate-500">No recurrence cases currently open for your program(s).</CardContent></Card> : <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
      {cases.map(c => {
        const isOpen = expandedKey === c.id;
        const tier = REQUIRED_ACTION_TIERS[c.requiredActionKey];
        const severityMeta = flagSeverityMeta(c.severity);
        const showLogAction = !["Resolved","Adjusted Below Threshold"].includes(c.status);
        const showRoute = tier.routingRequired && c.status === "Action Logged";
        const showResolve = (!tier.routingRequired && c.status === "Action Logged") || (tier.routingRequired && c.status === "Routed to Leadership");
        return <Card key={c.id} className={SURFACE}><CardContent className="p-4">
          <div className="flex items-start justify-between gap-3 cursor-pointer" onClick={() => setExpandedKey(isOpen ? null : c.id)}>
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">{c.code}</Badge>
                <Badge variant="outline" className={severityMeta.tone}>{severityMeta.label}</Badge>
                <Badge variant="outline" className={recurrenceCaseStatusTone(c.status)}>{c.status}</Badge>
              </div>
              <h3 className="mt-2 text-base font-bold">{c.cn}</h3>
              <p className="mt-1 text-sm text-slate-500">{c.name} {MIDDOT} {c.count} occurrences</p>
              <Badge variant="outline" className={`mt-2 ${tier.tone}`}>{tier.label}</Badge>
            </div>
            <ChevronRight size={18} className={`mt-1 shrink-0 text-slate-400 transition ${isOpen ? "rotate-90" : ""}`}/>
          </div>
          {isOpen && <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
            <div className="space-y-2">
              {(c.evaluationIds || []).map(id => {
                const evalRecord = evaluations.find(e => e.id === id);
                return <div key={id} className={`flex items-center justify-between bg-slate-50 p-2.5 ${RADIUS.panel}`}>
                  <p className="font-semibold text-[#1B61C9]">{id}</p>
                  {evalRecord && <Button size="sm" variant="outline" onClick={() => onOpen(evalRecord)}>View</Button>}
                </div>;
              })}
            </div>
            {(c.actionLog || []).length > 0 && <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase text-slate-500">Action Log</p>
              {c.actionLog.map((entry, idx) => <div key={idx} className={`border border-slate-200 bg-slate-50 p-2.5 text-sm ${RADIUS.panel} ${entry.system ? "italic text-slate-500" : ""}`}>
                <p>{entry.note}</p>
                <p className="mt-1 text-xs text-slate-400">{entry.loggedBy} {MIDDOT} {new Date(entry.loggedAt).toLocaleString()}</p>
              </div>)}
            </div>}
            {c.status === "Routed to Leadership" && <div className={`border border-[#5856D6]/30 bg-[#5856D6]/10 p-2.5 text-sm text-[#5856D6] ${RADIUS.panel}`}>Routed to Operational Lead and Program Director on {new Date(c.routedAt).toLocaleString()} by {c.routedBy}.</div>}
            {c.status === "Resolved" && <div className={`border border-[#34C759]/30 bg-[#34C759]/10 p-2.5 text-sm text-[#1F8B3B] ${RADIUS.panel}`}>Resolved by {c.resolvedBy} on {new Date(c.resolvedAt).toLocaleString()}.</div>}
            <div className="flex flex-wrap gap-2">
              {showLogAction && <Button size="sm" variant="outline" onClick={() => openLogAction(c)}><Pencil size={14}/> Log Action</Button>}
              {showRoute && <Button size="sm" className="bg-[#5856D6] hover:bg-[#4644B0]" onClick={() => onRouteToLeadership(c.id)}><SendHorizonal size={14}/> Route to Leadership</Button>}
              {showResolve && <Button size="sm" className="bg-[#34C759] hover:bg-[#28A745]" onClick={() => onResolveCase(c.id)}><CheckCircle2 size={14}/> Mark Resolved</Button>}
            </div>
          </div>}
        </CardContent></Card>;
      })}
    </div>}

    {actionModal && <Modal title={`Log action — ${actionModal.cn} ${MIDDOT} ${actionModal.code}`} onClose={() => setActionModal(null)}>
      <div className="space-y-3">
        <p className={`border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600 ${RADIUS.panel}`}>Required action: <strong>{REQUIRED_ACTION_TIERS[actionModal.requiredActionKey]?.label}</strong></p>
        <div><Label>Action taken</Label><Input className="mt-1.5" value={actionNote} onChange={e => setActionNote(e.target.value)} placeholder="Describe the coaching, retraining, or corrective step taken"/></div>
        <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setActionModal(null)}>Cancel</Button><Button className="bg-[#1B61C9] hover:bg-[#164E9E]" disabled={!actionNote.trim()} onClick={confirmLogAction}><Save size={15}/> Log action</Button></div>
      </div>
    </Modal>}
  </div>;
}

function OperationalLeadRecurrenceView({ user, recurrenceCases = [], onLogAction }) {
  const [actionModal, setActionModal] = useState(null);
  const [actionNote, setActionNote] = useState("");
  const myPrograms = user.programs || [];
  const routed = recurrenceCases
    .filter(c => myPrograms.includes(c.programName) && (c.status === "Routed to Leadership" || (c.status === "Resolved" && c.routedAt)))
    .sort((a, b) => new Date(b.routedAt || b.updatedAt) - new Date(a.routedAt || a.updatedAt));

  const openLogAction = c => { setActionModal(c); setActionNote(""); };
  const confirmLogAction = () => {
    if (!actionModal || !actionNote.trim()) return;
    onLogAction(actionModal.id, actionNote.trim());
    setActionModal(null);
  };

  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Operational Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Flag Recurrence</h2><p className="mt-1 text-sm text-slate-500">Recurrence cases routed to you and Program Director for escalated required actions. Log completion evidence here — the QA Lead verifies and closes each case.</p></div>
    {routed.length === 0 ? <Card className={`border-dashed border-slate-300 bg-white/80 ${RADIUS.card}`}><CardContent className="p-8 text-center text-slate-500">No recurrence cases have been routed to you yet.</CardContent></Card> : <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
      {routed.map(c => {
        const tier = REQUIRED_ACTION_TIERS[c.requiredActionKey];
        const severityMeta = flagSeverityMeta(c.severity);
        return <Card key={c.id} className={SURFACE}><CardContent className="p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">{c.code}</Badge>
            <Badge variant="outline" className={severityMeta.tone}>{severityMeta.label}</Badge>
            <Badge variant="outline" className={recurrenceCaseStatusTone(c.status)}>{c.status}</Badge>
          </div>
          <h3 className="mt-2 text-base font-bold">{c.cn}</h3>
          <p className="mt-1 text-sm text-slate-500">{c.name} {MIDDOT} {c.count} occurrences</p>
          <Badge variant="outline" className={`mt-2 ${tier.tone}`}>{tier.label}</Badge>
          {(c.actionLog || []).length > 0 && <div className="mt-3 space-y-1.5">
            {c.actionLog.map((entry, idx) => <div key={idx} className={`border border-slate-200 bg-slate-50 p-2.5 text-sm ${RADIUS.panel} ${entry.system ? "italic text-slate-500" : ""}`}>
              <p>{entry.note}</p>
              <p className="mt-1 text-xs text-slate-400">{entry.loggedBy} {MIDDOT} {new Date(entry.loggedAt).toLocaleString()}</p>
            </div>)}
          </div>}
          {c.status === "Routed to Leadership" && <div className="mt-3"><Button size="sm" variant="outline" onClick={() => openLogAction(c)}><Pencil size={14}/> Log Completion Evidence</Button></div>}
          {c.status === "Resolved" && <div className={`mt-3 border border-[#34C759]/30 bg-[#34C759]/10 p-2.5 text-sm text-[#1F8B3B] ${RADIUS.panel}`}>Resolved by {c.resolvedBy} on {new Date(c.resolvedAt).toLocaleString()}.</div>}
        </CardContent></Card>;
      })}
    </div>}
    {actionModal && <Modal title={`Log completion evidence — ${actionModal.cn} ${MIDDOT} ${actionModal.code}`} onClose={() => setActionModal(null)}>
      <div className="space-y-3">
        <div><Label>Evidence / notes</Label><Input className="mt-1.5" value={actionNote} onChange={e => setActionNote(e.target.value)} placeholder="Describe the corrective action completed and any supporting evidence"/></div>
        <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setActionModal(null)}>Cancel</Button><Button className="bg-[#1B61C9] hover:bg-[#164E9E]" disabled={!actionNote.trim()} onClick={confirmLogAction}><Save size={15}/> Log evidence</Button></div>
      </div>
    </Modal>}
  </div>;
}

function QALeadAuditHistoryView({ user, auditEvents = [], evaluations = [] }) {
  const [actionFilter, setActionFilter] = useState("All");
  const [actorFilter, setActorFilter] = useState("All");
  const myPrograms = user.programs || [];

  const evalProgramMap = {};
  evaluations.forEach(e => { evalProgramMap[e.id] = e.programName; });

  const scoped = auditEvents.filter(ev => {
    if (ev.entityType !== "Evaluation") return false;
    const programName = evalProgramMap[ev.entityId];
    return programName && myPrograms.includes(programName);
  });

  const actions = ["All", ...Array.from(new Set(scoped.map(e => e.action)))];
  const actors = ["All", ...Array.from(new Set(scoped.map(e => e.actor)))];
  const filtered = scoped.filter(ev => (actionFilter === "All" || ev.action === actionFilter) && (actorFilter === "All" || ev.actor === actorFilter));

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Audit History</h2><p className="mt-1 text-sm text-slate-500">Evaluation activity across your assigned program(s).</p></div>
      <div className="grid w-full grid-cols-2 gap-2 lg:w-96">
        <Select value={actionFilter} onValueChange={setActionFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{actions.map(a => <SelectItem key={a} value={a}>{a === "All" ? "All actions" : a}</SelectItem>)}</SelectContent></Select>
        <Select value={actorFilter} onValueChange={setActorFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{actors.map(a => <SelectItem key={a} value={a}>{a === "All" ? "All actors" : a}</SelectItem>)}</SelectContent></Select>
      </div>
    </div>

    <DataTable
      columns={[
        { key: "timestamp", label: "Timestamp", sortable: true },
        { key: "entityId", label: "Evaluation", sortable: true },
        { key: "action", label: "Action", sortable: true },
        { key: "actor", label: "Actor", sortable: true },
        { key: "details", label: "Details" },
      ]}
      rows={filtered}
      pageSize={10}
      initialSort={{ key: "timestamp", dir: "desc" }}
      emptyMessage="No audit events match the selected filters."
      renderRow={ev => <tr key={ev.id} className="border-b border-slate-100 bg-white last:border-0">
        <td className="px-3 py-1.5 text-xs text-slate-500">{ev.timestamp}</td>
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{ev.entityId}</td>
        <td className="px-3 py-1.5"><Badge variant="outline">{ev.action}</Badge></td>
        <td className="px-3 py-1.5">{ev.actor}</td>
        <td className="px-3 py-1.5 max-w-md text-sm text-slate-600">{ev.details}</td>
      </tr>}
    />
  </div>;
}

function QALeadReportsView({ user, evaluations = [], rubrics = [], reportDefinitions = [], recurrenceCases = [], timezone, onDrillDown }) {
  const [tab, setTab] = useState("overview");
  const myPrograms = user.programs || [];
  const scoped = evaluations.filter(e => myPrograms.includes(e.programName) && e.status !== "Open / Draft");
  const myCases = recurrenceCases.filter(c => myPrograms.includes(c.programName));
  const recurrenceResolutionRate = myCases.length > 0 ? Math.round((myCases.filter(c => c.status === "Resolved").length / myCases.length) * 100) : 0;
  const avgScore = scoped.length > 0 ? Math.round((scoped.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / scoped.length) * 10) / 10 : 0;
  const escalated = scoped.filter(e => e.reviewDecision === "Assigned to Operations");
  const closed = escalated.filter(e => e.status === "Completed / Closed");
  const returned = escalated.filter(e => (e.coachingHistory || []).length > 0);
  const acceptanceRate = (closed.length + returned.length) > 0 ? Math.round((closed.length / (closed.length + returned.length)) * 100) : 0;

  const rubricRows = rubrics.filter(r => r.active).map(r => {
    let total = 0, count = 0;
    scoped.forEach(e => {
      const result = (e.detail?.results || []).find(res => res.code === r.code);
      if (result && result.rating && result.rating !== "NA") { total += (Number(result.rating) / 5) * 100; count++; }
    });
    return { code: r.code, name: r.name, avg: count > 0 ? Math.round((total / count) * 10) / 10 : null, count };
  });

  const cnNames = Array.from(new Set(scoped.map(e => e.cn).filter(Boolean)));
  const cnRows = cnNames.map(name => {
    const cnEvals = scoped.filter(e => e.cn === name);
    const avg = cnEvals.length > 0 ? Math.round((cnEvals.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / cnEvals.length) * 10) / 10 : 0;
    return { name, count: cnEvals.length, avg };
  }).sort((a, b) => b.avg - a.avg);

  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>QA Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Reports</h2><p className="mt-1 text-sm text-slate-500">Live performance reporting across your assigned program(s).</p></div>
    <PageTabs tabs={[{ key: "overview", label: "Overview", icon: LayoutDashboard }, { key: "performance", label: "Performance", icon: BarChart3 }, { key: "custom", label: "Custom Reports", icon: Wand2 }]} active={tab} onChange={setTab}/>
    {tab === "overview" && <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <MetricCard label="Total evaluations" value={scoped.length} icon={ClipboardCheck} tone="blue"/>
      <MetricCard label="Average score" value={`${avgScore}%`} icon={CheckCircle2} tone="green"/>
      <MetricCard label="Escalation rate" value={`${scoped.length > 0 ? Math.round((escalated.length/scoped.length)*100) : 0}%`} icon={AlertTriangle} tone="amber"/>
      <MetricCard label="Coaching acceptance" value={`${acceptanceRate}%`} icon={Repeat2} tone="violet"/>
      <MetricCard label="Recurrence cases" value={myCases.length} icon={Repeat2} tone="amber"/>
      <MetricCard label="Recurrence resolution rate" value={`${recurrenceResolutionRate}%`} icon={CheckCircle2} tone="green"/>
    </div>}
    {tab === "performance" && <>
      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Rubric Performance</CardTitle></CardHeader><CardContent className="p-0"><DataTable columns={[{key:"label",label:"Rubric"},{key:"avg",label:"Average %",sortable:true},{key:"count",label:"# Rated",sortable:true}]} rows={rubricRows.map(r=>({...r,label:`${r.code} ${MIDDOT} ${r.name}`}))} pageSize={10} emptyMessage="No rubric data yet." renderRow={r => <tr key={r.code} className="border-b border-slate-100 last:border-0"><td className="px-3 py-1.5 font-semibold">{r.label}</td><td className="px-3 py-1.5">{r.avg !== null ? `${r.avg}%` : EMDASH}</td><td className="px-3 py-1.5">{r.count}</td></tr>}/></CardContent></Card>
      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Care Navigator Performance</CardTitle></CardHeader><CardContent className="p-0"><DataTable columns={[{key:"name",label:"Care Navigator",sortable:true},{key:"count",label:"# Evaluations",sortable:true},{key:"avg",label:"Avg Score",sortable:true}]} rows={cnRows} pageSize={10} emptyMessage="No evaluations recorded yet for your program(s)." renderRow={c => <tr key={c.name} className="border-b border-slate-100 last:border-0"><td className="px-3 py-1.5 font-semibold">{c.name}</td><td className="px-3 py-1.5">{c.count}</td><td className="px-3 py-1.5">{c.avg}%</td></tr>}/></CardContent></Card>
    </>}
    {tab === "custom" && <CustomReportsSection audience="QA Lead" reportDefinitions={reportDefinitions} evaluations={scoped} rubrics={rubrics} onDrillDown={onDrillDown}/>}
  </div>;
}
function EscalationOversightView({ user, evaluations = [], users = [], programs = [], timezone, onOpen }) {
  const [statusFilter, setStatusFilter] = useState("All");
  const [personFilter, setPersonFilter] = useState("All");
  const programName = code => programs.find(p => p.code === code)?.name || code || EMDASH;
  const myProgramNames = user.programs || [];
  const team = users.filter(u => u.role === "Operational Personnel" && u.status === "Active" && (u.programs || []).some(p => myProgramNames.includes(p)));
  const teamNames = team.map(t => t.name);

  const relevant = evaluations.filter(e =>
    (e.status === "Assigned to Operations" || e.status === "Coaching Delivered by Ops") &&
    teamNames.includes(e.owner) &&
    myProgramNames.includes(e.programName)
  );
  const filtered = relevant.filter(e => (statusFilter === "All" || e.status === statusFilter) && (personFilter === "All" || e.owner === personFilter));

  const openCount = relevant.filter(e => e.status === "Assigned to Operations").length;
  const coachingCount = relevant.filter(e => e.status === "Coaching Delivered by Ops").length;

  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Operational Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Escalation Oversight</h2><p className="mt-1 text-sm text-slate-500">Team-wide visibility into every active escalation across your program(s).</p></div>
    <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Total open escalations" value={relevant.length} icon={AlertTriangle} tone="amber"/><MetricCard label="Awaiting coaching" value={openCount} icon={Clock3} tone="blue"/><MetricCard label="Coaching submitted" value={coachingCount} icon={CheckCircle2} tone="violet"/></div>
    <div className="flex flex-col gap-2 sm:flex-row">
      <Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="h-10 bg-white sm:w-64"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All statuses</SelectItem><SelectItem value="Assigned to Operations">Assigned to Operations</SelectItem><SelectItem value="Coaching Delivered by Ops">Coaching Delivered by Ops</SelectItem></SelectContent></Select>
      <Select value={personFilter} onValueChange={setPersonFilter}><SelectTrigger className="h-10 bg-white sm:w-64"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All Operational Personnel</SelectItem>{team.map(t => <SelectItem key={t.id} value={t.name}>{t.name}</SelectItem>)}</SelectContent></Select>
    </div>
    <DataTable
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programName", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "deadline", label: "Deadline" },
        { key: "owner", label: "Assigned To", sortable: true },
        { key: "status", label: "Status", sortable: true },
        { key: "updated", label: "Updated", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={filtered}
      pageSize={10}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage="No active escalations match the selected filters."
      renderRow={e => <tr key={e.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#FF9500]/5">
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
        <td className="px-3 py-1.5"><Badge variant="outline">{e.programName || programName(e.programCode)}</Badge></td>
        <td className="px-3 py-1.5">{e.cn}</td>
        <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
        <td className="px-3 py-1.5"><SlaBadge evaluation={e} timezone={timezone}/></td>
        <td className="px-3 py-1.5">{e.owner}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge></td>
        <td className="px-3 py-1.5">{e.updated}</td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" onClick={() => onOpen(e)}>View</Button></td>
      </tr>}
    />
  </div>;
}

function CorrectiveActionsView({ user, evaluations = [], users = [], onOpen }) {
  const [outcomeFilter, setOutcomeFilter] = useState("All");
  const myProgramNames = user.programs || [];
  const team = users.filter(u => u.role === "Operational Personnel" && u.status === "Active" && (u.programs || []).some(p => myProgramNames.includes(p)));
  const teamNames = team.map(t => t.name);

  const withCoaching = evaluations.filter(e =>
    e.coachingResponse &&
    teamNames.includes(e.coachingResponse.submittedBy || e.owner) &&
    myProgramNames.includes(e.programName)
  );
  const outcomeOf = e => e.status === "Completed / Closed" ? "Accepted & Closed" : e.status === "Coaching Delivered by Ops" ? "Awaiting Review" : "Returned to Operations";
  const filtered = withCoaching.filter(e => outcomeFilter === "All" || outcomeOf(e) === outcomeFilter);

  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Operational Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Corrective Actions</h2><p className="mt-1 text-sm text-slate-500">Coaching and corrective-action content submitted by your team.</p></div>
    <Select value={outcomeFilter} onValueChange={setOutcomeFilter}><SelectTrigger className="h-10 w-full bg-white sm:w-64"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All outcomes</SelectItem><SelectItem value="Awaiting Review">Awaiting Review</SelectItem><SelectItem value="Accepted & Closed">Accepted & Closed</SelectItem><SelectItem value="Returned to Operations">Returned to Operations</SelectItem></SelectContent></Select>
    {filtered.length === 0 ? <Card className={`border-dashed border-slate-300 bg-white/80 ${RADIUS.card}`}><CardContent className="p-8 text-center text-slate-500">No corrective actions match the selected filter.</CardContent></Card> : <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
      {filtered.map(e => <Card key={e.id} className={SURFACE}><CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{e.id}</Badge><Badge variant="outline" className={statusStyle(e.status)}>{outcomeOf(e)}</Badge></div>
            <h3 className="mt-2 text-base font-bold">{e.cn}</h3>
            <p className="mt-1 text-sm text-slate-500">Operational Personnel: {e.coachingResponse?.submittedBy || e.owner}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => onOpen(e)}>View</Button>
        </div>
        <div className="mt-3 space-y-2.5">
          <div className={`bg-slate-50 p-2.5 ${RADIUS.panel}`}><p className="text-xs uppercase text-slate-400">Corrective Action</p><p className="mt-1 text-sm">{e.coachingResponse?.correctiveAction || EMDASH}</p></div>
          <div className={`bg-slate-50 p-2.5 ${RADIUS.panel}`}><p className="text-xs uppercase text-slate-400">Expected Improvement</p><p className="mt-1 text-sm">{e.coachingResponse?.expectedImprovement || EMDASH}</p></div>
        </div>
      </CardContent></Card>)}
    </div>}
  </div>;
}

function OperationalLeadReportsView({ user, evaluations = [], users = [], reportDefinitions = [], recurrenceCases = [], onDrillDown }) {
  const [tab, setTab] = useState("overview");
  const myProgramNames = user.programs || [];
  const team = users.filter(u => u.role === "Operational Personnel" && u.status === "Active" && (u.programs || []).some(p => myProgramNames.includes(p)));
  const teamNames = team.map(t => t.name);
  const handled = evaluations.filter(e => (teamNames.includes(e.owner) || teamNames.includes(e.coachingResponse?.submittedBy)) && myProgramNames.includes(e.programName));
  const closed = handled.filter(e => e.status === "Completed / Closed" && e.coachingResponse);
  const returned = handled.filter(e => (e.coachingHistory || []).length > 0);
  const acceptanceRate = (closed.length + returned.length) > 0 ? Math.round((closed.length / (closed.length + returned.length)) * 100) : 0;
  const myProgramNamesForCases = user.programs || [];
  const routedCases = recurrenceCases.filter(c => myProgramNamesForCases.includes(c.programName) && (c.status === "Routed to Leadership" || (c.status === "Resolved" && c.routedAt)));
  const routedResolutionRate = routedCases.length > 0 ? Math.round((routedCases.filter(c => c.status === "Resolved").length / routedCases.length) * 100) : 0;

  const byPerson = team.map(t => ({ name: t.name, count: handled.filter(e => e.owner === t.name || e.coachingResponse?.submittedBy === t.name).length }));
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>Operational Lead workspace</Badge><h2 className="mt-2 text-xl font-bold">Reports</h2><p className="mt-1 text-sm text-slate-500">Operations Coaching Summary {EMDASH} live data for your assigned program(s).</p></div>
    <PageTabs tabs={[{ key: "overview", label: "Overview", icon: LayoutDashboard }, { key: "custom", label: "Custom Reports", icon: Wand2 }]} active={tab} onChange={setTab}/>
    {tab === "overview" && <>
       <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Total escalations handled" value={handled.length} icon={ClipboardCheck} tone="blue"/><MetricCard label="Coaching acceptance rate" value={`${acceptanceRate}%`} icon={CheckCircle2} tone="green"/><MetricCard label="Returned for revision" value={returned.length} icon={Repeat2} tone="amber"/><MetricCard label="Recurrence cases routed to you" value={routedCases.length} icon={AlertTriangle} tone="violet"/><MetricCard label="Recurrence resolution rate" value={`${routedResolutionRate}%`} icon={CheckCircle2} tone="green"/></div>
      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Volume by Operational Personnel</CardTitle></CardHeader><CardContent className="space-y-2">
        {byPerson.map(p => <div key={p.name} className={`flex items-center justify-between bg-slate-50 p-2.5 ${RADIUS.panel}`}><p className="font-medium">{p.name}</p><Badge variant="outline">{p.count} evaluations</Badge></div>)}
        {byPerson.length === 0 && <p className="text-sm text-slate-500">No Operational Personnel assigned to your program(s) yet.</p>}
      </CardContent></Card>
    </>}
    {tab === "custom" && <CustomReportsSection audience="Operational Lead" reportDefinitions={reportDefinitions} evaluations={handled} rubrics={[]} onDrillDown={onDrillDown}/>}
  </div>;
}

function ProgramDirectorDashboard({ user, evaluations = [], rubrics = [], careNavigators = [], flags = [], timezone }) {
  const myProgramNames = user.programs || [];
  const [programFilter, setProgramFilter] = useState("All");
  const activeNames = programFilter === "All" ? myProgramNames : [programFilter];

  const scoped = evaluations.filter(e => activeNames.includes(e.programName) && e.status !== "Open / Draft");
  const decided = scoped.filter(e => e.reviewDecision);
  const escalated = decided.filter(e => e.reviewDecision === "Assigned to Operations");
  const escalationRate = decided.length > 0 ? Math.round((escalated.length / decided.length) * 100) : 0;
  const avgScore = scoped.length > 0 ? Math.round((scoped.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / scoped.length) * 10) / 10 : 0;
  const redFlagCount = scoped.reduce((sum, e) => sum + (e.redFlags?.length || 0), 0);
  const criticalFlagCount = scoped.reduce((sum, e) => sum + (e.criticalFlags?.length || 0), 0);
  const activeCNs = careNavigators.filter(c => c.status === "Active" && (c.programs || []).some(p => activeNames.includes(p))).length;

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Program Director workspace</Badge><h2 className="mt-2 text-xl font-bold">Executive Dashboard</h2><p className="mt-1 text-sm text-slate-500">Program health across {activeNames.join(", ") || "your assigned programs"}.</p></div>
      {myProgramNames.length > 1 && <Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 w-full bg-white lg:w-56"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramNames.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select>}
    </div>
    <CriticalDashboardCallout evaluations={scoped}/>
    <SlaOverdueCallout evaluations={scoped} timezone={timezone}/>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      <MetricCard label="Total evaluations" value={scoped.length} icon={ClipboardCheck} tone="blue"/>
      <MetricCard label="Average QA score" value={`${avgScore}%`} icon={CheckCircle2} tone="green"/>
      <MetricCard label="Escalation rate" value={`${escalationRate}%`} icon={AlertTriangle} tone="amber"/>
      <MetricCard label="Red Flags" value={redFlagCount} icon={Flag} tone="amber"/>
      <MetricCard label="Critical Failures" value={criticalFlagCount} icon={AlertTriangle} tone="violet"/>
      <MetricCard label="Active Care Navigators" value={activeCNs} icon={Users} tone="blue"/>
    </div>
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Score Classification Breakdown</CardTitle></CardHeader><CardContent><ClassificationBreakdownBar evaluations={scoped}/></CardContent></Card>
  </div>;
}

function ProgramDirectorPerformance({ user, evaluations = [], rubrics = [], careNavigators = [] }) {
  const myProgramNames = user.programs || [];
  const [programFilter, setProgramFilter] = useState("All");
  const activeNames = programFilter === "All" ? myProgramNames : [programFilter];
  const scoped = evaluations.filter(e => activeNames.includes(e.programName) && e.status !== "Open / Draft");

  const rubricRows = rubrics.filter(r => r.active).map(r => {
    let total = 0, count = 0;
    scoped.forEach(e => {
      const result = (e.detail?.results || []).find(res => res.code === r.code);
      if (result && result.rating && result.rating !== "NA") { total += (Number(result.rating) / 5) * 100; count++; }
    });
    return { code: r.code, name: r.name, avg: count > 0 ? Math.round((total / count) * 10) / 10 : null, count };
  });

  const cnNames = Array.from(new Set(scoped.map(e => e.cn).filter(Boolean)));
  const cnRows = cnNames.map(name => {
    const cnEvals = scoped.filter(e => e.cn === name);
    const avg = cnEvals.length > 0 ? Math.round((cnEvals.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / cnEvals.length) * 10) / 10 : 0;
    const redFlags = cnEvals.reduce((sum, e) => sum + (e.redFlags?.length || 0), 0);
    const criticalFlags = cnEvals.reduce((sum, e) => sum + (e.criticalFlags?.length || 0), 0);
    return { name, count: cnEvals.length, avg, redFlags, criticalFlags };
  });

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Program Director workspace</Badge><h2 className="mt-2 text-xl font-bold">Performance</h2><p className="mt-1 text-sm text-slate-500">Rubric and Care Navigator performance breakdown.</p></div>
      {myProgramNames.length > 1 && <Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 w-full bg-white lg:w-56"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramNames.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select>}
    </div>
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Rubric Performance</CardTitle></CardHeader><CardContent className="p-0"><DataTable columns={[{key:"label",label:"Rubric"},{key:"avg",label:"Average %",sortable:true},{key:"count",label:"# Evaluations Rated",sortable:true}]} rows={rubricRows.map(r=>({...r,label:`${r.code} ${MIDDOT} ${r.name}`}))} pageSize={10} emptyMessage="No rubric data yet." renderRow={r => <tr key={r.code} className="border-b border-slate-100 last:border-0"><td className="px-3 py-1.5 font-semibold">{r.label}</td><td className="px-3 py-1.5">{r.avg !== null ? `${r.avg}%` : EMDASH}</td><td className="px-3 py-1.5">{r.count}</td></tr>}/></CardContent></Card>
    <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Care Navigator Performance</CardTitle></CardHeader><CardContent className="p-0"><DataTable columns={[{key:"name",label:"Care Navigator",sortable:true},{key:"count",label:"# Evaluations",sortable:true},{key:"avg",label:"Avg Score",sortable:true},{key:"redFlags",label:"Red Flags",sortable:true},{key:"criticalFlags",label:"Critical Failures",sortable:true}]} rows={cnRows} pageSize={10} emptyMessage="No evaluations recorded yet for your program(s)." renderRow={c => <tr key={c.name} className="border-b border-slate-100 last:border-0"><td className="px-3 py-1.5 font-semibold">{c.name}</td><td className="px-3 py-1.5">{c.count}</td><td className="px-3 py-1.5">{c.avg}%</td><td className="px-3 py-1.5">{c.redFlags}</td><td className="px-3 py-1.5">{c.criticalFlags}</td></tr>}/></CardContent></Card>
  </div>;
}

function ProgramDirectorReportsView({ user, evaluations = [], rubrics = [], reportDefinitions = [], onDrillDown }) {
  const [tab, setTab] = useState("overview");
  const myProgramNames = user.programs || [];
  const [programFilter, setProgramFilter] = useState("All");
  const [trendPeriod, setTrendPeriod] = useState("day");
  const activeNames = programFilter === "All" ? myProgramNames : [programFilter];
  const scoped = evaluations.filter(e => activeNames.includes(e.programName) && e.status !== "Open / Draft");
  const avgScore = scoped.length > 0 ? Math.round((scoped.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / scoped.length) * 10) / 10 : 0;

  const rubricRows = rubrics.filter(r => r.active).map(r => {
    let total = 0, count = 0;
    scoped.forEach(e => {
      const result = (e.detail?.results || []).find(res => res.code === r.code);
      if (result && result.rating && result.rating !== "NA") { total += (Number(result.rating) / 5) * 100; count++; }
    });
    return { code: r.code, name: r.name, avg: count > 0 ? Math.round((total / count) * 10) / 10 : null };
  });
  const lowestRubrics = rubricRows.filter(r => r.avg !== null).sort((a, b) => a.avg - b.avg).slice(0, 3);

  const cnNames = Array.from(new Set(scoped.map(e => e.cn).filter(Boolean)));
  const cnAverages = cnNames.map(name => {
    const cnEvals = scoped.filter(e => e.cn === name);
    return { name, avg: Math.round((cnEvals.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / cnEvals.length) * 10) / 10 };
  }).sort((a, b) => b.avg - a.avg);

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Program Director workspace</Badge><h2 className="mt-2 text-xl font-bold">Reports</h2><p className="mt-1 text-sm text-slate-500">Program Director Overview {EMDASH} condensed executive summary.</p></div>
      {myProgramNames.length > 1 && <Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 w-full bg-white lg:w-56"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All my programs</SelectItem>{myProgramNames.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select>}
    </div>
    <PageTabs tabs={[{ key: "overview", label: "Overview", icon: LayoutDashboard }, { key: "trends", label: "Trends", icon: Activity }, { key: "custom", label: "Custom Reports", icon: Wand2 }]} active={tab} onChange={setTab}/>
    {tab === "overview" && <>
      <div className="grid gap-4 md:grid-cols-2"><MetricCard label="Total evaluations" value={scoped.length} icon={ClipboardCheck} tone="blue"/><MetricCard label="Average QA score" value={`${avgScore}%`} icon={CheckCircle2} tone="green"/></div>
      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Top Improvement Areas</CardTitle></CardHeader><CardContent className="space-y-2">{lowestRubrics.map(r => <div key={r.code} className={`flex items-center justify-between bg-[#FF9500]/10 p-2.5 ${RADIUS.panel}`}><p className="font-medium">{r.code} {MIDDOT} {r.name}</p><Badge variant="outline" className="border-[#FF9500]/40 bg-white text-[#B85E00]">{r.avg}%</Badge></div>)}{lowestRubrics.length===0 && <p className="text-sm text-slate-500">Not enough rated data yet to identify improvement areas.</p>}</CardContent></Card>
      <Card className={SURFACE}><CardHeader className="pb-2"><CardTitle className="text-base">Care Navigator Highlights</CardTitle></CardHeader><CardContent className="space-y-2">
        {cnAverages.slice(0, 3).map(c => <div key={c.name} className={`flex items-center justify-between bg-[#34C759]/10 p-2.5 ${RADIUS.panel}`}><p className="font-medium">{c.name}</p><Badge variant="outline" className="border-[#34C759]/40 bg-white text-[#1F8B3B]">{c.avg}%</Badge></div>)}
        {cnAverages.length === 0 && <p className="text-sm text-slate-500">No Care Navigator data available yet.</p>}
      </CardContent></Card>
    </>}
    {tab === "trends" && <Card className={SURFACE}><CardHeader className="flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-base">Program Director Classification Trends</CardTitle><Select value={trendPeriod} onValueChange={setTrendPeriod}><SelectTrigger className="h-9 w-36 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="day">By Day</SelectItem><SelectItem value="month">By Month</SelectItem></SelectContent></Select></CardHeader><CardContent><ClassificationTrendChart evaluations={scoped} periodMode={trendPeriod}/></CardContent></Card>}
    {tab === "custom" && <CustomReportsSection audience="Program Director" reportDefinitions={reportDefinitions} evaluations={scoped} rubrics={rubrics} onDrillDown={onDrillDown}/>}
  </div>;
}
const REPORT_METRICS = [
  { key: "count", label: "Count" },
  { key: "avgScore", label: "Average Score" },
  { key: "escalationRate", label: "Escalation Rate" },
  { key: "coachingAcceptanceRate", label: "Coaching Acceptance Rate" },
  { key: "avgTimeToSubmit", label: "Average Time-to-Submit" },
  { key: "slaCompliance", label: "SLA Compliance" },
  { key: "compliantAttempts", label: "Compliant Attempts" },
  { key: "noncompliantAttempts", label: "Noncompliant Attempts" },
  { key: "pendingAttempts", label: "Pending Attempts" },
  { key: "unknownAttempts", label: "Unknown Attempts" },
  { key: "notApplicableAttempts", label: "Not Applicable Attempts" },
  { key: "repeatedAttempts", label: "Repeated Attempts" },
  { key: "qasSubmissionCompliance", label: "QAS Submission Compliance" },
  { key: "qasReworkCompliance", label: "QAS Rework Compliance" },
  { key: "qaLeadReviewCompliance", label: "QA Lead Review Compliance" },
  { key: "opsCoachingCompliance", label: "Ops Coaching Compliance" },
  { key: "qaLeadVerificationCompliance", label: "QA Lead Verification Compliance" },
];
const STAGE_COMPLIANCE_METRICS = {
  qasSubmissionCompliance: SLA_STAGE_TYPES.QAS_SUBMISSION,
  qasReworkCompliance: SLA_STAGE_TYPES.QAS_REWORK,
  qaLeadReviewCompliance: SLA_STAGE_TYPES.QA_LEAD_REVIEW,
  opsCoachingCompliance: SLA_STAGE_TYPES.OPS_COACHING,
  qaLeadVerificationCompliance: SLA_STAGE_TYPES.QA_LEAD_VERIFICATION,
};
const COUNT_METRIC_KEYS = ["count","compliantAttempts","noncompliantAttempts","pendingAttempts","unknownAttempts","notApplicableAttempts","repeatedAttempts"];
function stageComplianceRate(attempts, stageType) {
  const finalized = safeArray(attempts).filter(a => a.stageType === stageType && [SLA_OUTCOMES.COMPLIANT, SLA_OUTCOMES.NONCOMPLIANT].includes(slaAttemptOutcome(a)));
  if (!finalized.length) return null;
  const compliant = finalized.filter(a => slaAttemptOutcome(a) === SLA_OUTCOMES.COMPLIANT).length;
  return Math.round((compliant / finalized.length) * 1000) / 10;
}
const REPORT_GROUP_BY = [
  { key: "none", label: "No grouping (single summary row)" },
  { key: "program", label: "Program" },
  { key: "cn", label: "Care Navigator" },
  { key: "qas", label: "QAS" },
  { key: "status", label: "Status" },
  { key: "classification", label: "Score Classification" },
  { key: "rubric", label: "Rubric (average % per rubric)" },
];
const REPORT_CHART_TYPES = [
  { key: "table", label: "Table" },
  { key: "metricCards", label: "Metric cards" },
  { key: "breakdownBar", label: "Classification breakdown bar" },
];

function groupKeyOf(evaluation, groupBy) {
  if (groupBy === "program") return evaluation.programName || evaluation.programCode || "Unassigned";
  if (groupBy === "cn") return evaluation.cn || "Unassigned";
  if (groupBy === "qas") return evaluation.qas || "Unassigned";
  if (groupBy === "status") return evaluation.status || "Unknown";
  if (groupBy === "classification") return evaluation.scoreClassification?.label || "Unclassified";
  return "All";
}

function applyReportFilters(evaluations, filters = {}) {
  return evaluations.filter(e => {
    if (filters.program && filters.program !== "All" && e.programCode !== filters.program && e.programName !== filters.program) return false;
    if (filters.status && filters.status !== "All" && e.status !== filters.status) return false;
    if (filters.classification && filters.classification !== "All" && e.scoreClassification?.key !== filters.classification) return false;
    if (filters.dateFrom) { const d = parseEvalDate(e.updated); if (!d || d < new Date(filters.dateFrom)) return false; }
    if (filters.dateTo) { const d = parseEvalDate(e.updated); if (!d || d > new Date(filters.dateTo)) return false; }
    return true;
  });
}

function runReportDefinition(definition, evaluations = [], rubrics = []) {
  const base = applyReportFilters(evaluations.filter(e => e.status !== "Open / Draft"), definition.filters);

  if (definition.groupBy === "rubric") {
    const rows = rubrics.filter(r => r.active).map(r => {
      let total = 0, count = 0; const matchingIds = [];
      base.forEach(e => {
        const result = (e.detail?.results || []).find(res => res.code === r.code);
        if (result && result.rating && result.rating !== "NA") { total += (Number(result.rating) / 5) * 100; count++; matchingIds.push(e.id); }
      });
      return { groupLabel: `${r.code} ${MIDDOT} ${r.name}`, count, avgScore: count > 0 ? Math.round((total / count) * 10) / 10 : null, escalationRate: null, coachingAcceptanceRate: null, avgTimeToSubmit: null, slaCompliance: null, compliantAttempts: null, noncompliantAttempts: null, pendingAttempts: null, unknownAttempts: null, notApplicableAttempts: null, repeatedAttempts: null, ...Object.fromEntries(Object.keys(STAGE_COMPLIANCE_METRICS).map(k => [k, null])), matchingIds };
    });
    return { rows, base };
  }

  const groups = {};
  base.forEach(e => {
    const key = groupKeyOf(e, definition.groupBy);
    if (!groups[key]) groups[key] = [];
    groups[key].push(e);
  });

  const rows = Object.entries(groups).map(([groupLabel, list]) => {
    const count = list.length;
    const avgScore = count > 0 ? Math.round((list.reduce((sum, e) => sum + (Number(e.score) || 0), 0) / count) * 10) / 10 : 0;
    const decided = list.filter(e => e.reviewDecision);
    const escalated = decided.filter(e => e.reviewDecision === "Assigned to Operations");
    const escalationRate = decided.length > 0 ? Math.round((escalated.length / decided.length) * 100) : 0;
    const closed = escalated.filter(e => e.status === "Completed / Closed");
    const returned = escalated.filter(e => (e.coachingHistory || []).length > 0);
    const coachingAcceptanceRate = (closed.length + returned.length) > 0 ? Math.round((closed.length / (closed.length + returned.length)) * 100) : 0;
    const tts=list.map(e=>e.timeToSubmitSnapshot?.businessHours??e.timeToSubmitBusinessHours).filter(v=>Number.isFinite(Number(v))).map(Number);const avgTimeToSubmit=tts.length?Math.round(tts.reduce((a,b)=>a+b,0)/tts.length*10)/10:null;const attempts=list.flatMap(e=>safeArray(e.slaAttempts));const finalized=attempts.filter(a=>[SLA_OUTCOMES.COMPLIANT,SLA_OUTCOMES.NONCOMPLIANT].includes(slaAttemptOutcome(a)));const comp=finalized.filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.COMPLIANT).length;const slaCompliance=finalized.length?Math.round(comp/finalized.length*1000)/10:null;
    const compliantAttempts=attempts.filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.COMPLIANT).length,noncompliantAttempts=attempts.filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.NONCOMPLIANT).length,pendingAttempts=attempts.filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.PENDING).length,unknownAttempts=attempts.filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.UNKNOWN).length,notApplicableAttempts=attempts.filter(a=>slaAttemptOutcome(a)===SLA_OUTCOMES.NOT_APPLICABLE).length,repeatedAttempts=attempts.filter(a=>a.attemptNumber>1).length;
    const stageRates=Object.fromEntries(Object.entries(STAGE_COMPLIANCE_METRICS).map(([metric,stage])=>[metric,stageComplianceRate(attempts,stage)]));
    return { ...stageRates, groupLabel, count, avgScore, escalationRate, coachingAcceptanceRate, avgTimeToSubmit, slaCompliance,compliantAttempts,noncompliantAttempts,pendingAttempts,unknownAttempts,notApplicableAttempts,repeatedAttempts, matchingIds: list.map(e => e.id) };
  }).sort((a, b) => b.count - a.count);

  return { rows, base };
}

function blankReportDefinition() {
  return { id: null, name: "", audience: "QA Lead", dataSource: "Evaluations", metrics: ["count", "avgScore"], groupBy: "program", filters: { program: "All", status: "All", classification: "All" }, chartType: "table", status: "Active" };
}

function ReportDefinitionViewer({ definition, evaluations, rubrics, onDrillDown }) {
  const { rows } = useMemo(() => runReportDefinition(definition, evaluations, rubrics), [definition, evaluations, rubrics]);
  const metricLabel = key => REPORT_METRICS.find(m => m.key === key)?.label || key;

  if (definition.chartType === "metricCards") {
    return <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {rows.map(r => <Card key={r.groupLabel} className={SURFACE}><CardContent className="p-4">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{r.groupLabel}</p>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          {definition.metrics.includes("count") && <p className="text-sm"><strong className="text-lg">{r.count}</strong> records</p>}
          {definition.metrics.includes("avgScore") && r.avgScore !== null && <p className="text-sm"><strong className="text-lg">{r.avgScore}%</strong> avg</p>}
          {definition.metrics.includes("escalationRate") && r.escalationRate !== null && <p className="text-sm"><strong className="text-lg">{r.escalationRate}%</strong> escalated</p>}
          {definition.metrics.includes("coachingAcceptanceRate") && r.coachingAcceptanceRate !== null && <p className="text-sm"><strong className="text-lg">{r.coachingAcceptanceRate}%</strong> accepted</p>}{definition.metrics.filter(m=>m!=="count"&&m!=="avgScore"&&m!=="escalationRate"&&m!=="coachingAcceptanceRate").map(m=><p key={m} className="text-sm"><strong className="text-lg">{r[m]===null||r[m]===undefined?EMDASH:COUNT_METRIC_KEYS.includes(m)?r[m]:m==="avgTimeToSubmit"?formatBusinessDuration(r[m]):`${r[m]}%`}</strong> {metricLabel(m)}</p>)}
        </div>
        {onDrillDown && r.matchingIds?.length > 0 && <button type="button" className="mt-2 text-xs font-semibold text-[#1B61C9] hover:underline" onClick={() => onDrillDown(r.matchingIds, r.groupLabel)}>View {r.count} record{r.count === 1 ? "" : "s"}</button>}
      </CardContent></Card>)}
      {rows.length === 0 && <p className="text-sm text-slate-500 md:col-span-4">No data matches this report's filters yet.</p>}
    </div>;
  }

  if (definition.chartType === "breakdownBar") {
    const ids = rows.flatMap(r => r.matchingIds);
    const matched = evaluations.filter(e => ids.includes(e.id));
    return <ClassificationBreakdownBar evaluations={matched}/>;
  }

  const columns = [{ key: "groupLabel", label: definition.groupBy === "rubric" ? "Rubric" : REPORT_GROUP_BY.find(g => g.key === definition.groupBy)?.label || "Group" }, ...definition.metrics.map(m => ({ key: m, label: metricLabel(m), sortable: true }))];
  if (onDrillDown) columns.push({ key: "action", label: "", className: "text-right" });

  return <DataTable
    columns={columns}
    rows={rows}
    rowKey={r => r.groupLabel}
    pageSize={10}
    emptyMessage="No data matches this report's filters yet."
    renderRow={r => <tr key={r.groupLabel} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
      <td className="px-3 py-1.5 font-semibold">{r.groupLabel}</td>
      {definition.metrics.map(m => <td key={m} className="px-3 py-1.5">{r[m] === null || r[m] === undefined ? EMDASH : (COUNT_METRIC_KEYS.includes(m) ? r[m] : m === "avgTimeToSubmit" ? formatBusinessDuration(r[m]) : `${r[m]}%`)}</td>)}
      {onDrillDown && <td className="px-3 py-1.5 text-right">{r.matchingIds?.length > 0 && <Button size="sm" variant="outline" onClick={() => onDrillDown(r.matchingIds, r.groupLabel)}>View {r.count}</Button>}</td>}
    </tr>}
  />;
}

function CustomReportsSection({ audience, reportDefinitions = [], evaluations, rubrics, onDrillDown }) {
  const mine = reportDefinitions.filter(r => r.audience === audience && (r.status || "Active") === "Active");
  if (mine.length === 0) return null;
  return <>
    {mine.map(def => <Card key={def.id} className={SURFACE}>
      <CardHeader className="pb-2"><div className="flex items-center gap-2"><Wand2 size={15} className="text-[#5856D6]"/><CardTitle className="text-base">{def.name}</CardTitle><Badge variant="outline" className="border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6]">Custom report</Badge></div></CardHeader>
      <CardContent><ReportDefinitionViewer definition={def} evaluations={evaluations} rubrics={rubrics} onDrillDown={onDrillDown}/></CardContent>
    </Card>)}
  </>;
}

function ReportBuilderWizard({ initial, programs = [], evaluations = [], rubrics = [], onSave, onCancel }) {
  const [def, setDef] = useState(() => initial || blankReportDefinition());
  const [previewRole, setPreviewRole] = useState(def.audience);
  const [message, setMessage] = useState("");
  const audiences = ROLES.filter(r => r !== "Administrator");
  const statusOptions = ["All", "Open / Draft", "Submitted for QA Lead Review", "Assigned to Operations", "Coaching Delivered by Ops", "Completed / Closed"];

  const toggleMetric = key => setDef(d => ({ ...d, metrics: d.metrics.includes(key) ? d.metrics.filter(m => m !== key) : [...d.metrics, key] }));
  const updateFilter = (key, value) => setDef(d => ({ ...d, filters: { ...d.filters, [key]: value } }));

  const save = () => {
    const name = def.name.trim();
    if (!name) return setMessage("Report name is required.");
    if (def.groupBy !== "rubric" && def.metrics.length === 0) return setMessage("Select at least one metric.");
    onSave({ ...def, name });
  };

  return <div className="space-y-5">
    <div className="grid gap-4 md:grid-cols-2">
      <div><Label>Report name</Label><Input className="mt-1.5 h-10" value={def.name} onChange={e => setDef({ ...def, name: e.target.value })} placeholder="e.g. Weekly Escalation Snapshot"/></div>
      <div><Label>Audience</Label><Select value={def.audience} onValueChange={v => { setDef({ ...def, audience: v }); setPreviewRole(v); }}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent>{audiences.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent></Select></div>

      <div><Label>Data source</Label><Select value={def.dataSource} onValueChange={v => setDef({ ...def, dataSource: v })}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Evaluations">Evaluations</SelectItem></SelectContent></Select><p className="mt-1 text-xs text-slate-500">Evaluations is the richest available dataset (program, CN, QAS, rubric results, flags, classification, status). Additional sources can be added in a future release.</p></div>
      <div><Label>Group by</Label><Select value={def.groupBy} onValueChange={v => setDef({ ...def, groupBy: v })}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent>{REPORT_GROUP_BY.map(g => <SelectItem key={g.key} value={g.key}>{g.label}</SelectItem>)}</SelectContent></Select></div>
    </div>

    {def.groupBy !== "rubric" && <div>
      <Label>Metrics</Label>
      <div className={`mt-1.5 flex flex-wrap gap-1.5 border bg-white p-2 ${RADIUS.control}`}>
        {REPORT_METRICS.map(m => <button type="button" key={m.key} onClick={() => toggleMetric(m.key)} className={`border px-3 py-1.5 text-sm font-medium transition ${RADIUS.control} ${def.metrics.includes(m.key) ? "border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]" : "border-slate-200 text-slate-600 hover:border-[#1B61C9]/40"}`}>{def.metrics.includes(m.key) ? "\u2713 " : ""}{m.label}</button>)}
      </div>
    </div>}

    <div className="grid gap-4 md:grid-cols-3">
      <div><Label>Filter: Program</Label><Select value={def.filters.program || "All"} onValueChange={v => updateFilter("program", v)}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All programs</SelectItem>{programs.map(p => <SelectItem key={p.code} value={p.code}>{p.name}</SelectItem>)}</SelectContent></Select></div>
      <div><Label>Filter: Status</Label><Select value={def.filters.status || "All"} onValueChange={v => updateFilter("status", v)}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent>{statusOptions.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent></Select></div>
      <div><Label>Filter: Classification</Label><Select value={def.filters.classification || "All"} onValueChange={v => updateFilter("classification", v)}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All classifications</SelectItem>{DEFAULT_CLASSIFICATION_THRESHOLDS.map(t => <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>)}</SelectContent></Select></div>
    </div>

    <div><Label>Visualization</Label><Select value={def.chartType} onValueChange={v => setDef({ ...def, chartType: v })}><SelectTrigger className="mt-1.5 h-10 md:w-64"><SelectValue/></SelectTrigger><SelectContent>{REPORT_CHART_TYPES.map(c => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent></Select></div>

    {message && <div role="alert" className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}

    <Card className={`${SURFACE} ring-2 ring-[#5856D6]/20`}>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
        <div className="flex items-center gap-2"><EyeIcon size={15} className="text-[#5856D6]"/><CardTitle className="text-base">Preview</CardTitle></div>
        <div className="flex items-center gap-2"><Label className="text-xs text-slate-500">Preview as role</Label><Select value={previewRole} onValueChange={setPreviewRole}><SelectTrigger className="h-9 w-44 bg-white"><SelectValue/></SelectTrigger><SelectContent>{audiences.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent></Select></div>
      </CardHeader>
      <CardContent>
        {previewRole !== def.audience && <p className="mb-3 text-xs text-[#B85E00]">Note: this report's configured audience is <strong>{def.audience}</strong>. You are previewing how it would render for <strong>{previewRole}</strong> {EMDASH} the underlying data shown is unchanged since this data source is not role-scoped beyond program assignment.</p>}
        <ReportDefinitionViewer definition={def} evaluations={evaluations} rubrics={rubrics}/>
      </CardContent>
    </Card>

    <div className="flex justify-end gap-2"><Button variant="outline" onClick={onCancel}>Cancel</Button><Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={save}><Save size={15}/> {initial ? "Save changes" : "Create report"}</Button></div>
  </div>;
}
function CsvImportModal({ title, templateColumns, onImport, onClose }) {
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState(null);
  const [error, setError] = useState("");

  const handleFile = e => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const { rows } = parseCSV(String(ev.target.result || ""));
        if (rows.length === 0) { setError("No data rows found in this file."); setParsed(null); return; }
        setError(""); setParsed(rows);
      } catch { setError("Could not parse this file as CSV."); setParsed(null); }
    };
    reader.readAsText(file);
  };

  return <Modal title={title} onClose={onClose} widthClass="max-w-lg">
    <div className="space-y-4">
      <div className={`border border-dashed border-slate-300 bg-slate-50 p-3 text-xs text-slate-500 ${RADIUS.panel}`}>
        <p className="font-semibold text-slate-600">Expected columns:</p>
        <p className="mt-1 font-mono">{templateColumns.join(", ")}</p>
      </div>
      <div>
        <Label>CSV file</Label>
        <div className="mt-1.5 flex items-center gap-2">
          <label className={`flex h-10 flex-1 cursor-pointer items-center gap-2 border bg-white px-3 text-sm text-slate-600 ${RADIUS.control} hover:border-[#1B61C9]/40`}>
            <Upload size={15}/> {fileName || "Choose a .csv file"}
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={handleFile}/>
          </label>
        </div>
      </div>
      {error && <div role="alert" className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3 text-sm text-[#D70015] ${RADIUS.panel}`}>{error}</div>}
      {parsed && <div className={`max-h-40 overflow-y-auto border p-2 text-xs text-slate-600 ${RADIUS.control}`}>
        <p className="mb-1 font-semibold text-slate-500">Preview ({parsed.length} row{parsed.length === 1 ? "" : "s"}):</p>
        {parsed.slice(0, 8).map((r, i) => <div key={i} className="truncate">{Object.values(r).join(" | ")}</div>)}
        {parsed.length > 8 && <p className="mt-1 italic text-slate-400">+{parsed.length - 8} more</p>}
      </div>}
      <div className="flex justify-end gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button><Button className="bg-[#1B61C9] hover:bg-[#164E9E]" disabled={!parsed} onClick={() => onImport(parsed)}><Upload size={15}/> Import {parsed?.length || ""}</Button></div>
    </div>
  </Modal>;
}

function ImportPreviewModal({ title, rows, onConfirm, onClose }) {
  const creates = rows.filter(r => r.status === "create");
  const merges = rows.filter(r => r.status === "merge");
  const skips = rows.filter(r => r.status === "skip");
  const badgeFor = status => status === "create"
    ? <Badge variant="outline" className="border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]">Create</Badge>
    : status === "merge"
      ? <Badge variant="outline" className="border-[#1B61C9]/30 bg-[#1B61C9]/10 text-[#1B61C9]">Merge</Badge>
      : <Badge variant="outline" className="border-slate-200 bg-slate-100 text-slate-500">Skip</Badge>;
  return <Modal title={title} onClose={onClose} widthClass="max-w-xl">
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 text-center text-sm">
        <div className={`border border-[#34C759]/30 bg-[#34C759]/10 p-2 ${RADIUS.control}`}><p className="text-lg font-bold text-[#1F8B3B]">{creates.length}</p><p className="text-xs text-[#1F8B3B]">Create</p></div>
        <div className={`border border-[#1B61C9]/30 bg-[#1B61C9]/10 p-2 ${RADIUS.control}`}><p className="text-lg font-bold text-[#1B61C9]">{merges.length}</p><p className="text-xs text-[#1B61C9]">Merge</p></div>
        <div className={`border border-slate-200 bg-slate-50 p-2 ${RADIUS.control}`}><p className="text-lg font-bold text-slate-500">{skips.length}</p><p className="text-xs text-slate-500">Skip</p></div>
      </div>
      <div className={`max-h-72 overflow-y-auto border ${RADIUS.control}`}>
        {rows.map((r, i) => <div key={i} className="flex items-start justify-between gap-3 border-b border-slate-100 p-2.5 text-sm last:border-0">
          <div className="min-w-0 flex-1"><p className="truncate font-medium text-slate-700">{r.label}</p>{r.reason && <p className="mt-0.5 text-xs text-slate-400">{r.reason}</p>}</div>
          {badgeFor(r.status)}
        </div>)}
        {rows.length === 0 && <p className="p-4 text-center text-sm text-slate-400">No rows to preview.</p>}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button className="bg-[#1B61C9] hover:bg-[#164E9E]" disabled={creates.length + merges.length === 0} onClick={onConfirm}>
          <Upload size={15}/> Commit {creates.length + merges.length} change{creates.length + merges.length === 1 ? "" : "s"}
        </Button>
      </div>
    </div>
  </Modal>;
}

function UserManagement({ items, setItems, currentUser, onAudit, programs = [], onSoftDelete }) {
  const blank = { name: "", email: "", role: "QAS", status: "Active", programs: [] };
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("All");
  const [pendingDelete, setPendingDelete] = useState(null);
  const [pendingDeactivation, setPendingDeactivation] = useState(null);
  const [pendingBulk, setPendingBulk] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [importOpen, setImportOpen] = useState(false);
  const [importPreview, setImportPreview] = useState(null);
  const [message, setMessage] = useState("");
  const { pushToast } = useToast();

  const activeProgramNames = programs.filter(p => (p.status || "Active") === "Active").map(p => p.name);
  const isProgramScoped = PROGRAM_SCOPED_ROLES.includes(form.role);

  const filtered = useMemo(() => items.filter(user => {
    const matchesQuery = `${user.name} ${user.email} ${user.role} ${user.status} ${(user.programs||[]).join(" ")}`.toLowerCase().includes(query.toLowerCase());
    const matchesRole = roleFilter === "All" || user.role === roleFilter;
    return matchesQuery && matchesRole;
  }), [items, query, roleFilter]);

  const reset = () => { setForm(blank); setEditingId(null); setMessage(""); };
  const edit = user => { setEditingId(user.id); setForm({ name: user.name, email: user.email, role: user.role, status: user.status, programs: [...(user.programs||[])] }); setMessage(""); };
  const toggleProgram = programName => setForm(current => ({ ...current, programs: current.programs.includes(programName) ? current.programs.filter(p => p !== programName) : [...current.programs, programName] }));

  const applyUpdate = (existing, nextForm) => {
    const updated = { ...existing, name: nextForm.name.trim(), email: nextForm.email.trim().toLowerCase(), role: nextForm.role, status: nextForm.status, programs: PROGRAM_SCOPED_ROLES.includes(nextForm.role) ? [...nextForm.programs] : [] };
    setItems(prev => prev.map(user => user.id === existing.id ? updated : user));
    const changes = [];
    if (existing.name !== updated.name) changes.push(`name ${existing.name} to ${updated.name}`);
    if (existing.email !== updated.email) changes.push(`email ${existing.email} to ${updated.email}`);
    if (existing.role !== updated.role) changes.push(`role ${existing.role} to ${updated.role}`);
    if (existing.status !== updated.status) changes.push(`status ${existing.status} to ${updated.status}`);
    const existingPrograms = (existing.programs||[]).join(", ") || "None";
    const updatedPrograms = updated.programs.join(", ") || "None";
    if (existingPrograms !== updatedPrograms) changes.push(`programs ${existingPrograms} to ${updatedPrograms}`);
    onAudit({ entityType: "Application User", entityId: String(existing.id), action: "Application User Updated", details: changes.length ? changes.join("; ") : "User profile saved without field changes." });
    pushToast(`${updated.name} updated successfully.`, "success");
    reset();
  };

  const save = () => {
    const name = form.name.trim();
    const email = form.email.trim().toLowerCase();
    if (!name || !email) return setMessage("Name and work email are required.");
    const duplicate = items.find(user => user.email.toLowerCase() === email && user.id !== editingId);
    if (duplicate) return setMessage("This work email is already assigned to another application user.");
    if (isProgramScoped && form.programs.length === 0) {
      setMessage("No programs assigned \u2014 this user will see an empty state until an Administrator assigns one. You can still save.");
    }

    if (editingId) {
      const existing = items.find(user => user.id === editingId);
      if (!existing) return;
      if (existing.id === currentUser.id && form.status === "Inactive") return setMessage("You cannot deactivate the currently signed-in administrator.");
      if (existing.status === "Active" && form.status === "Inactive") { setPendingDeactivation({ existing, nextForm: { ...form, name, email } }); return; }
      applyUpdate(existing, { ...form, name, email });
      return;
    }

    const created = { id: Date.now(), name, email, role: form.role, status: "Active", programs: isProgramScoped ? [...form.programs] : [] };
    setItems(prev => [...prev, created]);
    onAudit({ entityType: "Application User", entityId: String(created.id), action: "Application User Created", details: `${created.name}; ${created.email}; role ${created.role}; programs ${created.programs.join(", ") || "None"}; status Active.` });
    pushToast(`${created.name} created successfully.`, "success");
    reset();
  };

  const confirmDeactivation = () => { if (!pendingDeactivation) return; applyUpdate(pendingDeactivation.existing, pendingDeactivation.nextForm); setPendingDeactivation(null); };
  const requestDelete = user => { if (user.id === currentUser.id) return setMessage("The currently signed-in administrator cannot be deleted."); setPendingDelete(user); setMessage(""); };
  const confirmDelete = () => { if (!pendingDelete) return; const deleted = pendingDelete; setItems(prev => prev.filter(user => user.id !== deleted.id)); onAudit({ entityType: "Application User", entityId: String(deleted.id), action: "Application User Deleted", details: `${deleted.name}; ${deleted.email}; role ${deleted.role}.` }); onSoftDelete && onSoftDelete("Application User", String(deleted.id), `${deleted.name} (${deleted.email})`, deleted); pushToast(`${deleted.name} deleted. Recoverable from Recently Deleted for 7 days.`, "success"); if (editingId === deleted.id) reset(); setPendingDelete(null); };

  const selectedUsers = filtered.filter(u => selected.has(u.id));
  const bulkEligible = action => selectedUsers.filter(u => {
    if (action === "deactivate" && u.id === currentUser.id) return false;
    return u.status !== (action === "activate" ? "Active" : "Inactive");
  });
  const bulkExcludedCount = action => selectedUsers.length - bulkEligible(action).length;
  const confirmBulk = () => {
    if (!pendingBulk) return;
    const ids = bulkEligible(pendingBulk.action).map(u => u.id);
    const nextStatus = pendingBulk.action === "activate" ? "Active" : "Inactive";
    setItems(prev => prev.map(u => ids.includes(u.id) ? { ...u, status: nextStatus } : u));
    ids.forEach(id => { const u = items.find(x => x.id === id); onAudit({ entityType: "Application User", entityId: String(id), action: "Application User Updated", details: `${u?.name}; status ${u?.status || "Active"} to ${nextStatus} (bulk action).` }); });
    pushToast(`${ids.length} user${ids.length === 1 ? "" : "s"} ${nextStatus === "Active" ? "activated" : "deactivated"}.`, "success");
    setSelected(new Set());
    setPendingBulk(null);
  };

  const buildImportPreview = rows => {
    const lookup = buildProgramLookup(programs.filter(p => (p.status || "Active") === "Active"));
    const seenEmails = new Set();
    return rows.map(row => {
      const name = (row.name || row.Name || "").trim();
      const email = (row.email || row.Email || "").trim().toLowerCase();
      const role = (row.role || row.Role || "QAS").trim();
      const { resolved, unresolved } = resolveProgramTokens(row.programs || row.Programs || "", lookup);

      if (!name || !email) return { status: "skip", label: row.email || row.name || "(blank row)", reason: "Missing name or email." };
      if (!ROLES.includes(role)) return { status: "skip", label: `${name} <${email}>`, reason: `Unrecognized role "${role}".` };
      if (seenEmails.has(email)) return { status: "skip", label: `${name} <${email}>`, reason: "Duplicate email within this CSV file." };
      seenEmails.add(email);

      const existing = items.find(u => u.email.toLowerCase() === email);
      const scoped = PROGRAM_SCOPED_ROLES.includes(existing ? existing.role : role);
      if (existing) {
        const merged = Array.from(new Set([...(existing.programs || []), ...(scoped ? resolved : [])]));
        const willChange = merged.length !== (existing.programs || []).length;
        return { status: "merge", label: `${existing.name} <${email}>`, reason: willChange ? `Will merge in: ${resolved.filter(p => !(existing.programs || []).includes(p)).join(", ") || "no new programs"}${unresolved.length ? ` (unmatched: ${unresolved.join(", ")})` : ""}` : "Already has all listed programs — no change.", _existingId: existing.id, _mergedPrograms: merged };
      }
      if (scoped && resolved.length === 0) return { status: "skip", label: `${name} <${email}>`, reason: unresolved.length ? `No program matched (unmatched: ${unresolved.join(", ")}).` : "No program listed for a program-scoped role." };
      return { status: "create", label: `${name} <${email}>`, reason: `Role ${role}${resolved.length ? `; programs: ${resolved.join(", ")}` : ""}${unresolved.length ? ` (unmatched: ${unresolved.join(", ")})` : ""}`, _name: name, _email: email, _role: role, _programs: scoped ? resolved : [] };
    });
  };

  const commitImport = () => {
    if (!importPreview) return;
    const creates = importPreview.rows.filter(r => r.status === "create");
    const merges = importPreview.rows.filter(r => r.status === "merge" && r._mergedPrograms.length !== (items.find(u => u.id === r._existingId)?.programs || []).length);
    const newUsers = creates.map(r => ({ id: Date.now() + Math.random(), name: r._name, email: r._email, role: r._role, status: "Active", programs: r._programs }));
    if (newUsers.length) {
      setItems(prev => [...prev, ...newUsers]);
      newUsers.forEach(u => onAudit({ entityType: "Application User", entityId: String(u.id), action: "Application User Created", details: `${u.name}; ${u.email}; role ${u.role}; programs ${u.programs.join(", ") || "None"}; imported via CSV.` }));
    }
    merges.forEach(m => {
      setItems(prev => prev.map(u => u.id === m._existingId ? { ...u, programs: m._mergedPrograms } : u));
      onAudit({ entityType: "Application User", entityId: String(m._existingId), action: "Application User Updated", details: `Programs merged via CSV import: ${m._mergedPrograms.join(", ")}.` });
    });
    pushToast(`${newUsers.length} created, ${merges.length} merged, ${importPreview.rows.length - newUsers.length - merges.length} skipped.`, "success");
    setImportPreview(null);
    setImportOpen(false);
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">User Management</h2><p className="mt-1 text-sm text-slate-500">Create users, assign locked roles, program access and control application status.</p></div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="outline" onClick={() => setImportOpen(true)}><Upload size={15}/> Import CSV</Button>
        <div className="grid w-full gap-2 sm:grid-cols-[1fr_220px] sm:w-[480px]"><div className="relative"><Search className="absolute left-3 top-2.5 text-slate-400" size={16}/><Input className="h-10 bg-white pl-9" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search users"/></div><Select value={roleFilter} onValueChange={setRoleFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All roles</SelectItem>{ROLES.map(role=><SelectItem key={role} value={role}>{role}</SelectItem>)}</SelectContent></Select></div>
      </div>
    </div>

    <Card className={SURFACE}><CardHeader className="border-b bg-slate-50 py-3"><CardTitle className="text-base">{editingId ? "Edit Application User" : "Create Application User"}</CardTitle></CardHeader><CardContent className="grid gap-4 p-5 md:grid-cols-2">
      <div><Label>Full name</Label><Input className="mt-1.5 h-10" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Enter full name"/></div>
      <div><Label>Work email</Label><Input className="mt-1.5 h-10" type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} placeholder="name@organization.com"/></div>
      <div><Label>Locked role</Label><Select value={form.role} onValueChange={role=>setForm({...form,role})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent>{ROLES.map(role=><SelectItem key={role} value={role}>{role}</SelectItem>)}</SelectContent></Select></div>
      {editingId ? <div><Label>Account status</Label><Select value={form.status} onValueChange={status=>setForm({...form,status})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></div> : <div><Label>Account status</Label><div className={`mt-1.5 flex h-10 items-center border bg-[#34C759]/10 px-3 text-sm font-medium text-[#1F8B3B] ${RADIUS.control}`}>New users are created as Active</div></div>}

      {isProgramScoped && <div className="md:col-span-2">
        <Label>Program access</Label>
        <div className={`mt-1.5 flex min-h-10 flex-wrap gap-1.5 border bg-white p-2 ${RADIUS.control}`}>
          {activeProgramNames.length === 0 && <p className="p-1 text-sm text-slate-400">No active programs exist yet. Create one under Program Management first.</p>}
          {activeProgramNames.map(programName => <button type="button" key={programName} onClick={() => toggleProgram(programName)} className={`border px-3 py-1.5 text-sm font-medium transition ${RADIUS.control} ${form.programs.includes(programName) ? "border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]" : "border-slate-200 text-slate-600 hover:border-[#1B61C9]/40"}`}>{form.programs.includes(programName) ? "\u2713 " : ""}{programName}</button>)}
        </div>
        <p className="mt-1.5 text-xs text-slate-500">Determines which programs' evaluations, escalations, and reports this user can access. A user can be saved with zero programs {EMDASH} they will see an empty state prompting them to contact an Administrator.</p>
      </div>}
      {!isProgramScoped && <div className={`md:col-span-2 border bg-slate-50 p-3 text-sm text-slate-500 ${RADIUS.panel}`}>Administrators are not scoped to a program {EMDASH} they manage all programs.</div>}

      {message && <div role="alert" aria-live="polite" className={`md:col-span-2 border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}
      <div className="md:col-span-2 flex justify-end gap-2">{editingId&&<Button variant="outline" onClick={reset}><X size={15}/> Cancel</Button>}<Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={save}>{editingId?<><Save size={15}/> Save changes</>:<><Plus size={15}/> Create user</>}</Button></div>
    </CardContent></Card>

    <BulkActionBar count={selected.size} onClear={() => setSelected(new Set())} actions={[
      { key: "bulk-activate", label: `Activate${bulkExcludedCount("activate") ? ` (${bulkExcludedCount("activate")} excluded)` : ""}`, icon: CheckCircle2, className: "border-[#34C759]/40 text-[#1F8B3B]", disabledReason: bulkEligible("activate").length === 0 ? "Selection has no eligible Inactive users." : null, onClick: () => setPendingBulk({ action: "activate" }) },
      { key: "bulk-deactivate", label: `Deactivate${bulkExcludedCount("deactivate") ? ` (${bulkExcludedCount("deactivate")} excluded)` : ""}`, icon: AlertTriangle, className: "border-[#FF9500]/40 text-[#B85E00]", disabledReason: bulkEligible("deactivate").length === 0 ? "Selection has no eligible Active users (you cannot bulk-deactivate yourself)." : null, onClick: () => setPendingBulk({ action: "deactivate" }) },
    ]}/>

    <DataTable
      selectable
      selectedIds={selected}
      onSelectionChange={setSelected}
      columns={[
        { key: "name", label: "User", sortable: true },
        { key: "role", label: "Role", sortable: true },
        { key: "programs", label: "Programs" },
        { key: "status", label: "Status", sortable: true },
        { key: "actions", label: "Actions", className: "text-right" },
      ]}
      rows={filtered}
      pageSize={8}
      initialSort={{ key: "name", dir: "asc" }}
      emptyMessage="No users match the selected search and role filter."
      renderRow={(item, { checkboxCell }) => <tr key={item.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#5856D6]/5">
        {checkboxCell}
        <td className="px-3 py-1.5"><p className="font-semibold">{item.name}</p><p className="text-xs text-slate-500">{item.email}</p></td>
        <td className="px-3 py-1.5"><Badge variant="outline">{item.role}</Badge></td>
        <td className="px-3 py-1.5">{PROGRAM_SCOPED_ROLES.includes(item.role) ? ((item.programs||[]).length ? (item.programs||[]).map(p=><Badge key={p} variant="outline" className="mr-1 mb-1">{p}</Badge>) : <span className="text-xs italic text-[#B85E00]">None assigned</span>) : <span className="text-xs text-slate-400">All programs</span>}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(item.status)}>{item.status}</Badge></td>
        <td className="px-3 py-1.5"><div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={()=>edit(item)}><Pencil size={14}/> Edit</Button><Button size="sm" variant="outline" disabled={item.id===currentUser.id} className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10 disabled:cursor-not-allowed disabled:opacity-40" onClick={()=>requestDelete(item)}><Trash2 size={14}/> Delete</Button></div></td>
      </tr>}
    />

    {pendingDeactivation && <Modal title="Deactivate application user?" onClose={() => setPendingDeactivation(null)}>
      <div className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3.5 text-sm text-[#8A5200] ${RADIUS.panel}`}><p className="font-semibold">{pendingDeactivation.existing.name}</p><p className="mt-1">This user will no longer be able to sign in until reactivated.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDeactivation(null)}>Cancel</Button><Button className="bg-[#FF9500] hover:bg-[#CC7A00]" onClick={confirmDeactivation}>Deactivate user</Button></div>
    </Modal>}

    {pendingDelete && <Modal title="Delete application user?" onClose={() => setPendingDelete(null)}>
      <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDelete.name}</p><p className="mt-1">This removes the user from application access. It can be restored from Recently Deleted within 7 days.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDelete}><Trash2 size={15}/> Delete user</Button></div>
    </Modal>}

    {pendingBulk && <Modal title={`${pendingBulk.action === "activate" ? "Activate" : "Deactivate"} selected users?`} onClose={() => setPendingBulk(null)}>
      <div className={`border p-3.5 text-sm ${RADIUS.panel} ${pendingBulk.action === "activate" ? "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]" : "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#8A5200]"}`}>
        <p className="font-semibold">{bulkEligible(pendingBulk.action).length} user{bulkEligible(pendingBulk.action).length === 1 ? "" : "s"} will be {pendingBulk.action === "activate" ? "activated" : "deactivated"}.</p>
        {bulkExcludedCount(pendingBulk.action) > 0 && <p className="mt-1">{bulkExcludedCount(pendingBulk.action)} selected record{bulkExcludedCount(pendingBulk.action) === 1 ? "" : "s"} excluded.</p>}
        <div className="mt-2 max-h-32 overflow-y-auto text-xs">{bulkEligible(pendingBulk.action).map(u => <div key={u.id}>{u.name} {MIDDOT} {u.email}</div>)}</div>
      </div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setPendingBulk(null)}>Cancel</Button><Button className={pendingBulk.action === "activate" ? "bg-[#34C759] hover:bg-[#28A745]" : "bg-[#FF9500] hover:bg-[#CC7A00]"} onClick={confirmBulk}>Confirm</Button></div>
    </Modal>}

    {importOpen && <CsvImportModal title="Import Users from CSV" templateColumns={["name", "email", "role", "programs (name or code, semicolon-separated)"]} onImport={rows => { setImportPreview({ rows: buildImportPreview(rows) }); setImportOpen(false); }} onClose={() => setImportOpen(false)}/>}
    {importPreview && <ImportPreviewModal title="Review User Import" rows={importPreview.rows} onConfirm={commitImport} onClose={() => setImportPreview(null)}/>}
  </div>;
}
function ReportsManagement({ items = [], setItems, onAudit, reportDefinitions = [], setReportDefinitions, programs = [], evaluations = [], rubrics = [] }) {
  const [tab, setTab] = useState("manage");
  const blank = { name: "", audience: "QA Lead", description: "", status: "Active" };
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  const [query, setQuery] = useState("");
  const [audienceFilter, setAudienceFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [pendingDelete, setPendingDelete] = useState(null);
  const [pendingDeactivate, setPendingDeactivate] = useState(null);
  const [message, setMessage] = useState("");
  const { pushToast } = useToast();
  const audiences = ROLES.filter(role => role !== "Administrator");

  const filtered = useMemo(() => items.filter(report => {
    const text = `${report.name} ${report.description || ""} ${report.audience} ${report.status}`.toLowerCase();
    return text.includes(query.toLowerCase()) &&
      (audienceFilter === "All" || report.audience === audienceFilter) &&
      (statusFilter === "All" || report.status === statusFilter);
  }), [items, query, audienceFilter, statusFilter]);

  const reset = () => { setForm(blank); setEditingId(null); setMessage(""); };
  const edit = report => { setEditingId(report.id); setForm({ name: report.name, audience: report.audience, description: report.description || "", status: report.status || "Active" }); setMessage(""); };

  const applyUpdate = (existing, nextForm) => {
    const updated = { ...existing, name: nextForm.name.trim(), audience: nextForm.audience, description: nextForm.description.trim(), status: nextForm.status };
    setItems(prev => prev.map(report => report.id === existing.id ? updated : report));
    onAudit({ entityType: "Report Configuration", entityId: String(existing.id), action: "Report Configuration Updated", details: `${updated.name}; audience ${updated.audience}; status ${updated.status}.` });
    pushToast(`${updated.name} updated successfully.`, "success");
    reset();
  };

  const save = () => {
    const name = form.name.trim();
    if (!name) return setMessage("Report name is required.");
    if (items.some(report => report.id !== editingId && report.name.toLowerCase() === name.toLowerCase())) return setMessage("A report configuration with this name already exists.");
    if (editingId) {
      const existing = items.find(report => report.id === editingId);
      if (!existing) return;
      const nextForm = { ...form, name };
      if (existing.status === "Active" && nextForm.status === "Inactive") { setPendingDeactivate({ existing, nextForm }); return; }
      applyUpdate(existing, nextForm);
      return;
    }
    const created = { id: Date.now(), name, audience: form.audience, description: form.description.trim(), status: "Active" };
    setItems(prev => [...prev, created]);
    onAudit({ entityType: "Report Configuration", entityId: String(created.id), action: "Report Configuration Created", details: `${created.name}; audience ${created.audience}; status Active.` });
    pushToast(`${created.name} created successfully.`, "success");
    reset();
  };

  const confirmDelete = () => { if (!pendingDelete) return; const deleted = pendingDelete; setItems(prev => prev.filter(report => report.id !== deleted.id)); onAudit({ entityType: "Report Configuration", entityId: String(deleted.id), action: "Report Configuration Deleted", details: `${deleted.name}; audience ${deleted.audience}.` }); pushToast(`${deleted.name} deleted.`, "success"); if (editingId === deleted.id) reset(); setPendingDelete(null); };

  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingDefinition, setEditingDefinition] = useState(null);
  const [previewDefinition, setPreviewDefinition] = useState(null);
  const [pendingDefDelete, setPendingDefDelete] = useState(null);

  const saveDefinition = def => {
    if (def.id) {
      setReportDefinitions(prev => prev.map(d => d.id === def.id ? def : d));
      onAudit({ entityType: "Report Configuration", entityId: String(def.id), action: "Custom Report Updated", details: `${def.name}; audience ${def.audience}; data source ${def.dataSource}; group by ${def.groupBy}.` });
      pushToast(`${def.name} updated successfully.`, "success");
    } else {
      const created = { ...def, id: Date.now(), createdBy: "Administrator" };
      setReportDefinitions(prev => [...prev, created]);
      onAudit({ entityType: "Report Configuration", entityId: String(created.id), action: "Custom Report Created", details: `${created.name}; audience ${created.audience}; data source ${created.dataSource}; group by ${created.groupBy}.` });
      pushToast(`${def.name} created successfully.`, "success");
    }
    setBuilderOpen(false);
    setEditingDefinition(null);
  };
  const confirmDefDelete = () => {
    if (!pendingDefDelete) return;
    setReportDefinitions(prev => prev.filter(d => d.id !== pendingDefDelete.id));
    onAudit({ entityType: "Report Configuration", entityId: String(pendingDefDelete.id), action: "Custom Report Deleted", details: `${pendingDefDelete.name}.` });
    pushToast(`${pendingDefDelete.name} deleted.`, "success");
    setPendingDefDelete(null);
  };
  const toggleDefStatus = def => {
    const updated = { ...def, status: def.status === "Active" ? "Inactive" : "Active" };
    setReportDefinitions(prev => prev.map(d => d.id === def.id ? updated : d));
    onAudit({ entityType: "Report Configuration", entityId: String(def.id), action: "Custom Report Updated", details: `${def.name}; status ${def.status} to ${updated.status}.` });
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">Reports Management</h2><p className="mt-1 text-sm text-slate-500">Configure report registry entries and build live custom reports from evaluation data.</p></div>
    </div>

    <div className="flex gap-2 border-b border-slate-200">
      <button type="button" onClick={() => setTab("manage")} className={`border-b-2 px-3 py-2 text-sm font-semibold transition ${tab === "manage" ? "border-[#1B61C9] text-[#1B61C9]" : "border-transparent text-slate-500 hover:text-slate-700"}`}><Table2 size={14} className="mr-1.5 inline"/> Manage Reports</button>
      <button type="button" onClick={() => setTab("builder")} className={`border-b-2 px-3 py-2 text-sm font-semibold transition ${tab === "builder" ? "border-[#5856D6] text-[#5856D6]" : "border-transparent text-slate-500 hover:text-slate-700"}`}><Wand2 size={14} className="mr-1.5 inline"/> Report Builder</button>
    </div>

    {tab === "manage" && <>
      <div className="grid w-full gap-2 md:grid-cols-3"><div className="relative"><Search className="absolute left-3 top-2.5 text-slate-400" size={16}/><Input className="h-10 bg-white pl-9" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search reports"/></div><Select value={audienceFilter} onValueChange={setAudienceFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All audiences</SelectItem>{audiences.map(role=><SelectItem key={role} value={role}>{role}</SelectItem>)}</SelectContent></Select><Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All statuses</SelectItem><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></div>
      <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Total reports" value={items.length} icon={BarChart3} tone="blue"/><MetricCard label="Active reports" value={items.filter(item=>item.status==="Active").length} icon={CheckCircle2} tone="green"/><MetricCard label="Inactive reports" value={items.filter(item=>item.status==="Inactive").length} icon={Clock3} tone="amber"/></div>
      <Card className={SURFACE}><CardHeader className="border-b bg-slate-50 py-3"><CardTitle className="text-base">{editingId ? "Edit Report Configuration" : "Create Report Configuration"}</CardTitle></CardHeader><CardContent className="grid gap-4 p-5 md:grid-cols-2">
        <div><Label>Report name</Label><Input className="mt-1.5 h-10" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Enter report name"/></div>
        <div><Label>Audience role</Label><Select value={form.audience} onValueChange={audience=>setForm({...form,audience})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent>{audiences.map(role=><SelectItem key={role} value={role}>{role}</SelectItem>)}</SelectContent></Select></div>
        <div className="md:col-span-2"><Label>Description</Label><Input className="mt-1.5 h-10" value={form.description} onChange={e=>setForm({...form,description:e.target.value})} placeholder="Describe the purpose and intended content"/></div>
        {editingId ? <div><Label>Status</Label><Select value={form.status} onValueChange={status=>setForm({...form,status})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></div> : <div><Label>Status</Label><div className={`mt-1.5 flex h-10 items-center border bg-[#34C759]/10 px-3 text-sm font-medium text-[#1F8B3B] ${RADIUS.control}`}>New report configurations are Active</div></div>}
        {message&&<div role="alert" aria-live="polite" className={`md:col-span-2 border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}
        <div className="md:col-span-2 flex justify-end gap-2">{editingId&&<Button variant="outline" onClick={reset}><X size={15}/> Cancel</Button>}<Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={save}>{editingId?<><Save size={15}/> Save changes</>:<><Plus size={15}/> Create report</>}</Button></div>
      </CardContent></Card>
      <DataTable
        columns={[
          { key: "name", label: "Report", sortable: true },
          { key: "audience", label: "Audience", sortable: true },
          { key: "status", label: "Status", sortable: true },
          { key: "actions", label: "Actions", className: "text-right" },
        ]}
        rows={filtered}
        pageSize={8}
        initialSort={{ key: "name", dir: "asc" }}
        emptyMessage="No report configurations match the selected filters."
        renderRow={report => <tr key={report.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#5856D6]/5">
          <td className="px-3 py-1.5"><p className="font-semibold">{report.name}</p><p className="mt-0.5 text-xs text-slate-500">{report.description||"No description provided"}</p></td>
          <td className="px-3 py-1.5"><Badge variant="outline">{report.audience}</Badge></td>
          <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(report.status)}>{report.status}</Badge></td>
          <td className="px-3 py-1.5"><div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={()=>edit(report)}><Pencil size={14}/> Edit</Button><Button size="sm" variant="outline" className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={()=>setPendingDelete(report)}><Trash2 size={14}/> Delete</Button></div></td>
        </tr>}
      />
      {pendingDeactivate && <Modal title="Deactivate report configuration?" onClose={() => setPendingDeactivate(null)}>
        <div className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3.5 text-sm text-[#8A5200] ${RADIUS.panel}`}><p className="font-semibold">{pendingDeactivate.existing.name}</p><p className="mt-1">This report will be unavailable to its assigned audience until reactivated.</p></div>
        <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDeactivate(null)}>Cancel</Button><Button className="bg-[#FF9500] hover:bg-[#CC7A00]" onClick={()=>{applyUpdate(pendingDeactivate.existing,pendingDeactivate.nextForm);setPendingDeactivate(null)}}>Deactivate report</Button></div>
      </Modal>}
      {pendingDelete && <Modal title="Delete report configuration?" onClose={() => setPendingDelete(null)}>
        <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDelete.name}</p><p className="mt-1">This permanently removes the report configuration. This action cannot be undone.</p></div>
        <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDelete}><Trash2 size={15}/> Delete report</Button></div>
      </Modal>}
    </>}

    {tab === "builder" && <>
      {!builderOpen && <>
        <div className="flex items-center justify-between">
          <p className="text-sm text-slate-500">Build a custom, live report from evaluation data {EMDASH} choose metrics, grouping and filters, preview as the target role, then publish it to that role's Reports page.</p>
          <Button className="bg-[#5856D6] hover:bg-[#4644B0]" onClick={() => { setEditingDefinition(null); setBuilderOpen(true); }}><Plus size={15}/> Build Custom Report</Button>
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          {reportDefinitions.map(def => <Card key={def.id} className={SURFACE}><CardContent className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div><div className="flex flex-wrap items-center gap-2"><Wand2 size={14} className="text-[#5856D6]"/><h3 className="text-base font-bold">{def.name}</h3><Badge variant="outline" className={statusStyle(def.status)}>{def.status}</Badge></div><p className="mt-1 text-sm text-slate-500">Audience: {def.audience} {MIDDOT} Group by: {REPORT_GROUP_BY.find(g => g.key === def.groupBy)?.label} {MIDDOT} {REPORT_CHART_TYPES.find(c => c.key === def.chartType)?.label}</p></div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setPreviewDefinition(def)}><EyeIcon size={14}/> Preview</Button>
                <Button size="sm" variant="outline" onClick={() => { setEditingDefinition(def); setBuilderOpen(true); }}><Pencil size={14}/> Edit</Button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => toggleDefStatus(def)}>{def.status === "Active" ? "Deactivate" : "Activate"}</Button>
              <Button size="sm" variant="outline" className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={() => setPendingDefDelete(def)}><Trash2 size={14}/> Delete</Button>
            </div>
          </CardContent></Card>)}
          {reportDefinitions.length === 0 && <Card className={`border-dashed border-slate-300 bg-white/80 lg:col-span-2 ${RADIUS.card}`}><CardContent className="p-10 text-center text-slate-500">No custom reports have been built yet.</CardContent></Card>}
        </div>
      </>}
      {builderOpen && <ReportBuilderWizard initial={editingDefinition} programs={programs} evaluations={evaluations} rubrics={rubrics} onSave={saveDefinition} onCancel={() => { setBuilderOpen(false); setEditingDefinition(null); }}/>}
    </>}

    {previewDefinition && <Modal title={`Preview: ${previewDefinition.name}`} onClose={() => setPreviewDefinition(null)} widthClass="max-w-2xl">
      <ReportDefinitionViewer definition={previewDefinition} evaluations={evaluations} rubrics={rubrics}/>
    </Modal>}
    {pendingDefDelete && <Modal title="Delete custom report?" onClose={() => setPendingDefDelete(null)}>
      <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDefDelete.name}</p><p className="mt-1">This permanently removes the report definition and its audience view. This action cannot be undone.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setPendingDefDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDefDelete}><Trash2 size={15}/> Delete report</Button></div>
    </Modal>}
  </div>;
}
function FlagManagement({ items = [], setItems, rubrics = [], programs = [], evaluations = [], onAudit }) {
  const programOptions = programs.filter(p => (p.status || "Active") === "Active").map(p => p.name);
  const blank = { code: "", name: "", description: "", type: "Red Flag", severity: "None", rubricCode: "None", programs: [], status: "Active" };
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("All");
  const [programFilter, setProgramFilter] = useState("All");
  const [pendingDelete, setPendingDelete] = useState(null);
  const [pendingDeactivate, setPendingDeactivate] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [pendingBulk, setPendingBulk] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importPreview, setImportPreview] = useState(null);
  const [message, setMessage] = useState("");
  const { pushToast } = useToast();

  const normalizedItems = items.map(item => ({ ...item, description: item.description || item.name || "", severity: item.severity || null, rubricCode: item.rubricCode || "None", programs: Array.isArray(item.programs) ? item.programs : [], status: item.status || "Active" }));
  const filtered = normalizedItems.filter(item => {
    const text = `${item.code} ${item.name} ${item.description} ${item.type} ${item.severity || ""} ${item.rubricCode} ${item.programs.join(" ")}`.toLowerCase();
    return text.includes(query.toLowerCase()) && (typeFilter === "All" || item.type === typeFilter) && (programFilter === "All" || item.programs.includes(programFilter));
  });

  const isReferenced = flag => evaluations.some(e =>
    (e.redFlags || []).some(f => f.code === flag.code) ||
    (e.criticalFlags || []).some(f => f.code === flag.code)
  );

  const reset = () => { setForm(blank); setEditingId(null); setMessage(""); };
  const toggleProgram = program => setForm(current => ({ ...current, programs: current.programs.includes(program) ? current.programs.filter(value => value !== program) : [...current.programs, program] }));
  const edit = item => { setEditingId(item.id); setForm({ code: item.code, name: item.name, description: item.description || "", type: item.type, severity: item.severity || "None", rubricCode: item.rubricCode || "None", programs: item.programs?.length ? [...item.programs] : [], status: item.status || "Active" }); setMessage(""); };

  const applyUpdate = (existing, nextForm) => {
    const updated = { ...existing, code: nextForm.code.trim().toUpperCase(), name: nextForm.name.trim(), description: nextForm.description.trim(), type: nextForm.type, severity: nextForm.severity === "None" ? null : nextForm.severity, rubricCode: nextForm.rubricCode, programs: [...nextForm.programs], status: nextForm.status };
    setItems(previous => previous.map(item => item.id === existing.id ? updated : item));
    onAudit({ entityType: "Flag Definition", entityId: String(existing.id), action: "Flag Definition Updated", details: `${updated.code}; ${updated.type}; severity ${updated.severity || "Unassigned"}; rubric ${updated.rubricCode}; programs ${updated.programs.join(", ")}; status ${existing.status || "Active"} to ${updated.status}.` });
    pushToast(`${updated.code} updated successfully.`, "success");
    reset();
  };

  const save = () => {
    const code = form.code.trim().toUpperCase();
    const name = form.name.trim();
    const description = form.description.trim();
    if (!code || !name || !description) return setMessage("Flag number, name and description are required.");
    if (form.programs.length === 0) return setMessage("Select at least one associated program.");
    if (items.some(item => item.id !== editingId && String(item.code).toUpperCase() === code)) return setMessage("Flag number must be unique.");
    if (editingId) {
      const existing = normalizedItems.find(item => item.id === editingId);
      if (!existing) return;
      const nextForm = { ...form, code, name, description };
      if (existing.status === "Active" && nextForm.status === "Inactive") { setPendingDeactivate({ existing, nextForm }); return; }
      applyUpdate(existing, nextForm);
      return;
    }
    const created = { id: Date.now(), code, name, description, type: form.type, severity: form.severity === "None" ? null : form.severity, rubricCode: form.rubricCode, programs: [...form.programs], status: "Active" };
    setItems(previous => [...previous, created]);
    onAudit({ entityType: "Flag Definition", entityId: String(created.id), action: "Flag Definition Created", details: `${created.code}; ${created.type}; severity ${created.severity || "Unassigned"}; rubric ${created.rubricCode}; programs ${created.programs.join(", ")}.` });
    pushToast(`${created.code} created successfully.`, "success");
    reset();
  };

  const requestDelete = item => {
    if (isReferenced(item)) { setMessage(`${item.code} is referenced by historical evaluations and cannot be deleted. Deactivate it instead.`); return; }
    setPendingDelete(item);
  };
  const confirmDelete = () => { if (!pendingDelete) return; const deleted = pendingDelete; setItems(previous => previous.filter(item => item.id !== deleted.id)); onAudit({ entityType: "Flag Definition", entityId: String(deleted.id), action: "Flag Definition Deleted", details: `${deleted.code}; ${deleted.name}.` }); pushToast(`${deleted.code} deleted.`, "success"); if (editingId === deleted.id) reset(); setPendingDelete(null); };

  const selectedFlags = filtered.filter(f => selected.has(f.id));
  const bulkEligible = action => selectedFlags.filter(f => f.status !== (action === "activate" ? "Active" : "Inactive"));
  const confirmBulk = () => {
    if (!pendingBulk) return;
    const ids = bulkEligible(pendingBulk.action).map(f => f.id);
    const nextStatus = pendingBulk.action === "activate" ? "Active" : "Inactive";
    setItems(prev => prev.map(f => ids.includes(f.id) ? { ...f, status: nextStatus } : f));
    ids.forEach(id => { const f = items.find(x => x.id === id); onAudit({ entityType: "Flag Definition", entityId: String(id), action: "Flag Definition Updated", details: `${f?.code}; status ${f?.status || "Active"} to ${nextStatus} (bulk action).` }); });
    pushToast(`${ids.length} flag${ids.length === 1 ? "" : "s"} ${nextStatus === "Active" ? "activated" : "deactivated"}.`, "success");
    setSelected(new Set());
    setPendingBulk(null);
  };

  const buildImportPreview = rows => {
    const rubricLookup = new Map(rubrics.filter(r => r.active).map(r => [r.code.toLowerCase(), r.code]));
    const programLookup = buildProgramLookup(programs.filter(p => (p.status || "Active") === "Active"));
    const seenCodes = new Set();
    return rows.map(row => {
      const code = (row.code || row.Code || "").trim().toUpperCase();
      const name = (row.name || row.Name || "").trim();
      const description = (row.description || row.Description || "").trim();
      const rawType = (row.type || row.Type || "").trim().toLowerCase();
      const type = rawType.includes("critical") ? "Critical Failure" : rawType.includes("red") ? "Red Flag" : "";
      const rawSeverity = (row.severity || row.Severity || "").trim().toLowerCase();
      const severity = rawSeverity.includes("critical") ? "Critical" : rawSeverity.includes("high") ? "High" : rawSeverity.includes("medium") ? "Medium" : null;
      const rubricRaw = (row.rubricCode || row.rubric || row.Rubric || "").trim();

      const rubricCode = rubricRaw ? (rubricLookup.get(rubricRaw.toLowerCase()) || null) : "None";
      const { resolved, unresolved } = resolveProgramTokens(row.programs || row.Programs || "", programLookup);

      if (!code || !name || !description) return { status: "skip", label: code || name || "(blank row)", reason: "Missing code, name, or description." };
      if (!type) return { status: "skip", label: `${code} ${MIDDOT} ${name}`, reason: `Type must be "Red Flag" or "Critical Failure" (got "${row.type || row.Type || ""}").` };
      if (seenCodes.has(code) || items.some(f => String(f.code).toUpperCase() === code)) return { status: "skip", label: `${code} ${MIDDOT} ${name}`, reason: "Flag code already exists (must be unique)." };
      if (resolved.length === 0) return { status: "skip", label: `${code} ${MIDDOT} ${name}`, reason: unresolved.length ? `No program matched (unmatched: ${unresolved.join(", ")}).` : "At least one associated program is required." };
      seenCodes.add(code);
      return { status: "create", label: `${code} ${MIDDOT} ${name}`, reason: `${type}; severity: ${severity || "unassigned"}; rubric: ${rubricCode === "None" ? "none" : rubricCode}; programs: ${resolved.join(", ")}${unresolved.length ? ` (unmatched: ${unresolved.join(", ")})` : ""}`, _code: code, _name: name, _description: description, _type: type, _severity: severity, _rubricCode: rubricCode || "None", _programs: resolved };
    });
  };
  const commitImport = () => {
    if (!importPreview) return;
    const creates = importPreview.rows.filter(r => r.status === "create");
    const newFlags = creates.map(r => ({ id: Date.now() + Math.random(), code: r._code, name: r._name, description: r._description, type: r._type, severity: r._severity, rubricCode: r._rubricCode, programs: r._programs, status: "Active" }));
    if (newFlags.length) {
      setItems(prev => [...prev, ...newFlags]);
      newFlags.forEach(f => onAudit({ entityType: "Flag Definition", entityId: String(f.id), action: "Flag Definition Created", details: `${f.code}; ${f.type}; rubric ${f.rubricCode}; programs ${f.programs.join(", ")}; imported via CSV.` }));
    }
    pushToast(`${newFlags.length} created, ${importPreview.rows.length - newFlags.length} skipped.`, "success");
    setImportPreview(null);
    setImportOpen(false);
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">Flag Management</h2><p className="mt-1 text-sm text-slate-500">Manage Red Flags and Critical Failures, optional rubric relationships and program associations.</p></div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="outline" onClick={() => setImportOpen(true)}><Upload size={15}/> Import CSV</Button>
        <div className="grid w-full gap-2 md:grid-cols-3 xl:w-[620px]"><div className="relative"><Search className="absolute left-3 top-2.5 text-slate-400" size={16}/><Input className="h-10 bg-white pl-9" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search flags"/></div><Select value={typeFilter} onValueChange={setTypeFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All flag types</SelectItem><SelectItem value="Red Flag">Red Flags</SelectItem><SelectItem value="Critical Failure">Critical Failures</SelectItem></SelectContent></Select><Select value={programFilter} onValueChange={setProgramFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="All">All programs</SelectItem>{programOptions.map(program=><SelectItem key={program} value={program}>{program}</SelectItem>)}</SelectContent></Select></div>
      </div>
    </div>
    <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Total flag definitions" value={normalizedItems.length} icon={Flag} tone="blue"/><MetricCard label="Red Flags" value={normalizedItems.filter(item=>item.type==="Red Flag").length} icon={Flag} tone="amber"/><MetricCard label="Critical Failures" value={normalizedItems.filter(item=>item.type==="Critical Failure").length} icon={AlertTriangle} tone="violet"/></div>
    <Card className={SURFACE}><CardHeader className="border-b bg-slate-50 py-3"><CardTitle className="text-base">{editingId ? "Edit Flag Definition" : "Add Flag Definition"}</CardTitle></CardHeader><CardContent className="grid gap-4 p-5 md:grid-cols-2">
      <div><Label>Flag #</Label><Input className="mt-1.5 h-10" value={form.code} onChange={event=>setForm({...form,code:event.target.value})} placeholder="RF-01 or CF-01"/></div>
      <div><Label>Flag type</Label><Select value={form.type} onValueChange={type=>setForm({...form,type})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Red Flag">Red Flag</SelectItem><SelectItem value="Critical Failure">Critical Failure</SelectItem></SelectContent></Select></div>
      <div><Label>Severity</Label><Select value={form.severity} onValueChange={severity=>setForm({...form,severity})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="None">Unassigned</SelectItem>{FLAG_SEVERITIES.map(s=><SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}</SelectContent></Select><p className="mt-1 text-xs text-slate-500">Drives Recurrence Required Actions — a repeated Critical-severity flag triggers Immediate Leadership Review.</p></div>
      <div><Label>Name</Label><Input className="mt-1.5 h-10" value={form.name} onChange={event=>setForm({...form,name:event.target.value})} placeholder="Short flag name"/></div>
      <div><Label>Associated Rubric (Optional)</Label><Select value={form.rubricCode} onValueChange={rubricCode=>setForm({...form,rubricCode})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="None">No associated rubric</SelectItem>{rubrics.filter(rubric=>rubric.active).map(rubric=><SelectItem key={rubric.code} value={rubric.code}>{rubric.code} {MIDDOT} {rubric.name}</SelectItem>)}</SelectContent></Select></div>
      <div className="md:col-span-2"><Label>Description</Label><Input className="mt-1.5 h-10" value={form.description} onChange={event=>setForm({...form,description:event.target.value})} placeholder="Describe the flag condition and expected concern"/></div>
      <div className="md:col-span-2"><Label>Associated Program</Label><div className={`mt-1.5 flex min-h-10 flex-wrap gap-1.5 border bg-white p-2 ${RADIUS.control}`}>{programOptions.length===0 && <p className="p-1 text-sm text-slate-400">No active programs exist yet. Create one under Program Management first.</p>}{programOptions.map(program=><button type="button" key={program} onClick={()=>toggleProgram(program)} className={`border px-3 py-1.5 text-sm font-medium transition ${RADIUS.control} ${form.programs.includes(program)?"border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]":"border-slate-200 text-slate-600 hover:border-[#1B61C9]/40"}`}>{form.programs.includes(program)?"\u2713 ":""}{program}</button>)}</div></div>
      {editingId && <div><Label>Status</Label><Select value={form.status} onValueChange={status=>setForm({...form,status})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></div>}
      {message && <div role="alert" aria-live="polite" className={`md:col-span-2 border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}
      <div className="md:col-span-2 flex justify-end gap-2">{editingId&&<Button variant="outline" onClick={reset}><X size={15}/> Cancel</Button>}<Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={save}>{editingId?<><Save size={15}/> Save changes</>:<><Plus size={15}/> Add flag</>}</Button></div>
    </CardContent></Card>

    <BulkActionBar count={selected.size} onClear={() => setSelected(new Set())} actions={[
      { key: "bulk-activate", label: "Activate", icon: CheckCircle2, className: "border-[#34C759]/40 text-[#1F8B3B]", onClick: () => setPendingBulk({ action: "activate" }) },
      { key: "bulk-deactivate", label: "Deactivate", icon: AlertTriangle, className: "border-[#FF9500]/40 text-[#B85E00]", onClick: () => setPendingBulk({ action: "deactivate" }) },
    ]}/>

    <DataTable
      selectable
      selectedIds={selected}
      onSelectionChange={setSelected}
      columns={[
         { key: "code", label: "Flag", sortable: true },
        { key: "type", label: "Type", sortable: true },
        { key: "severity", label: "Severity", sortable: true },
        { key: "rubricCode", label: "Rubric" },
        { key: "status", label: "Status", sortable: true },
        { key: "actions", label: "Actions", className: "text-right" },
      ]}
      rows={filtered}
      pageSize={8}
      initialSort={{ key: "code", dir: "asc" }}
      emptyMessage="No flag definitions match the selected filters."
      renderRow={(item, { checkboxCell }) => <tr key={item.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#5856D6]/5">
        {checkboxCell}
        <td className="px-3 py-1.5"><Badge className={item.type==="Critical Failure"?"bg-[#5856D6]/10 text-[#5856D6] hover:bg-[#5856D6]/10":"bg-[#FF9500]/10 text-[#B85E00] hover:bg-[#FF9500]/10"}>{item.code}</Badge><p className="mt-1 text-sm font-semibold">{item.name}</p><p className="text-xs text-slate-500">{item.description}</p></td>
        <td className="px-3 py-1.5">{item.type}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={flagSeverityMeta(item.severity).tone}>{flagSeverityMeta(item.severity).label}</Badge></td>
        <td className="px-3 py-1.5">{item.rubricCode==="None"?EMDASH:item.rubricCode}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(item.status)}>{item.status}</Badge></td>
        <td className="px-3 py-1.5"><div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={()=>edit(item)}><Pencil size={14}/> Edit</Button><Button size="sm" variant="outline" aria-label={`Delete ${item.code}`} className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={()=>requestDelete(item)}><Trash2 size={14}/></Button></div></td>
      </tr>}
    />
    {pendingDeactivate && <Modal title="Deactivate flag definition?" onClose={() => setPendingDeactivate(null)}>
      <div className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3.5 text-sm text-[#8A5200] ${RADIUS.panel}`}><p className="font-semibold">{pendingDeactivate.existing.code} {MIDDOT} {pendingDeactivate.existing.name}</p><p className="mt-1">The flag will be unavailable for new evaluations but remains preserved in historical records.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDeactivate(null)}>Cancel</Button><Button className="bg-[#FF9500] hover:bg-[#CC7A00]" onClick={()=>{applyUpdate(pendingDeactivate.existing,pendingDeactivate.nextForm);setPendingDeactivate(null)}}>Deactivate flag</Button></div>
    </Modal>}
    {pendingDelete && <Modal title="Delete flag definition?" onClose={() => setPendingDelete(null)}>
      <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDelete.code} {MIDDOT} {pendingDelete.name}</p><p className="mt-1">This permanently removes the definition from Flag Management. This is only offered for flags with no evaluation history.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDelete}><Trash2 size={15}/> Delete flag</Button></div>
    </Modal>}
    {pendingBulk && <Modal title={`${pendingBulk.action === "activate" ? "Activate" : "Deactivate"} selected flags?`} onClose={() => setPendingBulk(null)}>
      <div className={`border p-3.5 text-sm ${RADIUS.panel} ${pendingBulk.action === "activate" ? "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]" : "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#8A5200]"}`}>
        <p className="font-semibold">{bulkEligible(pendingBulk.action).length} flag{bulkEligible(pendingBulk.action).length === 1 ? "" : "s"} will be {pendingBulk.action === "activate" ? "activated" : "deactivated"}.</p>
        <div className="mt-2 max-h-32 overflow-y-auto text-xs">{bulkEligible(pendingBulk.action).map(f => <div key={f.id}>{f.code} {MIDDOT} {f.name}</div>)}</div>
      </div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setPendingBulk(null)}>Cancel</Button><Button className={pendingBulk.action === "activate" ? "bg-[#34C759] hover:bg-[#28A745]" : "bg-[#FF9500] hover:bg-[#CC7A00]"} onClick={confirmBulk}>Confirm</Button></div>
    </Modal>}
    {importOpen && <CsvImportModal title="Import Flags from CSV" templateColumns={["code", "name", "description", "type (Red Flag / Critical Failure)", "severity (Critical / High / Medium, optional)", "rubricCode (optional)", "programs (name or code, semicolon-separated)"]} onImport={rows => { setImportPreview({ rows: buildImportPreview(rows) }); setImportOpen(false); }} onClose={() => setImportOpen(false)}/>}
    {importPreview && <ImportPreviewModal title="Review Flag Import" rows={importPreview.rows} onConfirm={commitImport} onClose={() => setImportPreview(null)}/>}
  </div>;
}
function ProgramManagement({ items = [], setItems, rubrics = [], flags = [], onAudit, onSoftDelete }) {
  const emptyProgram = { code: "", name: "", description: "", rubricCodes: [], rubricWeights: {}, flagCodes: [], classificationThresholds: JSON.parse(JSON.stringify(DEFAULT_CLASSIFICATION_THRESHOLDS)), status: "Active" };
  const [form, setForm] = useState(emptyProgram);
  const [editingId, setEditingId] = useState(null);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [pendingDelete, setPendingDelete] = useState(null);
  const [pendingDeactivate, setPendingDeactivate] = useState(null);
  const { pushToast } = useToast();

  const activeRubrics = rubrics.filter(rubric => rubric.active);
  const activeFlags = flags.filter(flag => (flag.status || "Active") === "Active");
  const filteredPrograms = items.filter(program => `${program.code} ${program.name} ${program.description || ""} ${program.status || "Active"}`.toLowerCase().includes(query.toLowerCase()));

  const totalRubricWeight = form.rubricCodes.reduce((sum, code) => sum + (Number(form.rubricWeights[code]) || 0), 0);

  const reset = () => { setForm(emptyProgram); setEditingId(null); setMessage(""); };

  const toggleRubric = code => {
    setForm(current => {
      const included = current.rubricCodes.includes(code);
      const nextCodes = included ? current.rubricCodes.filter(c => c !== code) : [...current.rubricCodes, code];
      const nextWeights = { ...current.rubricWeights };
      if (included) delete nextWeights[code];
      else if (nextWeights[code] === undefined) nextWeights[code] = 0;
      return { ...current, rubricCodes: nextCodes, rubricWeights: nextWeights };
    });
  };

  const updateRubricWeight = (code, value) => setForm(current => ({ ...current, rubricWeights: { ...current.rubricWeights, [code]: value } }));
  const toggleFlagValue = value => setForm(current => ({ ...current, flagCodes: current.flagCodes.includes(value) ? current.flagCodes.filter(item => item !== value) : [...current.flagCodes, value] }));
  const updateThreshold = (key, value) => setForm(current => ({ ...current, classificationThresholds: current.classificationThresholds.map(t => t.key === key ? { ...t, min: value } : t) }));

  const editProgram = program => {
    setEditingId(program.id);
    setForm({
      code: program.code, name: program.name, description: program.description || "",
      rubricCodes: [...(program.rubricCodes || [])], rubricWeights: { ...(program.rubricWeights || {}) },
      flagCodes: [...(program.flagCodes || [])],
      classificationThresholds: Array.isArray(program.classificationThresholds) && program.classificationThresholds.length ? JSON.parse(JSON.stringify(program.classificationThresholds)) : JSON.parse(JSON.stringify(DEFAULT_CLASSIFICATION_THRESHOLDS)),
      status: program.status || "Active"
    });
    setMessage("");
  };

  const commitUpdate = (existing, nextProgram) => {
    const updated = { ...existing, ...nextProgram, code: nextProgram.code.trim().toUpperCase(), name: nextProgram.name.trim(), description: nextProgram.description.trim() };
    const cutoffs = updated.classificationThresholds || [];
    const cutoffSummary = ["meets", "medium", "high"].map(key => `${cutoffs.find(t => t.key === key)?.label || key} ${cutoffs.find(t => t.key === key)?.min ?? EMDASH}%`).join(" / ");
    setItems(previous => previous.map(program => program.id === existing.id ? updated : program));
    onAudit({ entityType: "Program", entityId: String(existing.id), action: "Program Updated", details: `${updated.code}; ${updated.rubricCodes.length} rubrics (weights total 100%); ${updated.flagCodes.length} flags; classification cutoffs ${cutoffSummary}; status ${updated.status}.` });
    pushToast(`${updated.name} updated successfully.`, "success");
    reset();
  };

  const saveProgram = () => {
    const code = form.code.trim().toUpperCase();
    const name = form.name.trim();
    if (!code || !name) return setMessage("Program code and name are required.");
    if (!form.rubricCodes.length) return setMessage("Assign at least one rubric.");
    const totalWeight = form.rubricCodes.reduce((sum, code) => sum + (Number(form.rubricWeights[code]) || 0), 0);
    if (totalWeight !== 100) return setMessage(`Selected rubric weights must total exactly 100% for this program. Currently ${totalWeight}%.`);
    const meets = Number(form.classificationThresholds.find(t => t.key === "meets")?.min);
    const medium = Number(form.classificationThresholds.find(t => t.key === "medium")?.min);
    const high = Number(form.classificationThresholds.find(t => t.key === "high")?.min);
    if ([meets, medium, high].some(v => Number.isNaN(v) || v < 0 || v > 100)) return setMessage("Score Classification cutoffs must be numbers between 0 and 100.");
    if (!(meets > medium && medium > high && high > 0)) return setMessage("Score Classification cutoffs must be strictly descending: Meets Standard % > Medium % > High % > 0%.");
    const duplicate = items.some(program => program.id !== editingId && (String(program.code).toUpperCase() === code || String(program.name).toLowerCase() === name.toLowerCase()));
    if (duplicate) return setMessage("Program code and program name must be unique.");
    if (editingId) {
      const existing = items.find(program => program.id === editingId);
      if (!existing) return;
      const nextProgram = { ...form, code, name };
      if ((existing.status || "Active") === "Active" && nextProgram.status === "Inactive") { setPendingDeactivate({ existing, nextProgram }); return; }
      commitUpdate(existing, nextProgram);
      return;
    }
    const created = { id: Date.now(), ...form, code, name, status: "Active" };
    setItems(previous => [...previous, created]);
    onAudit({ entityType: "Program", entityId: String(created.id), action: "Program Created", details: `${created.code}; ${created.rubricCodes.length} rubrics (weights total 100%); ${created.flagCodes.length} flags; classification cutoffs Meets ${meets}% / Medium ${medium}% / High ${high}%.` });
    pushToast(`${created.name} created successfully.`, "success");
    reset();
  };

  const confirmDelete = () => { if (!pendingDelete) return; const deleted = pendingDelete; setItems(previous => previous.filter(program => program.id !== deleted.id)); onAudit({ entityType: "Program", entityId: String(deleted.id), action: "Program Deleted", details: `${deleted.code}; ${deleted.name}.` }); onSoftDelete && onSoftDelete("Program", String(deleted.id), `${deleted.code} ${MIDDOT} ${deleted.name}`, deleted); pushToast(`${deleted.name} deleted. Recoverable from Recently Deleted for 7 days.`, "success"); if (editingId === deleted.id) reset(); setPendingDelete(null); };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">Program Management</h2><p className="text-sm text-slate-500">Programs control the rubrics, weights, Red Flags and Critical Failures available in new evaluations.</p></div>
      <div className="relative w-full lg:w-80"><Search className="absolute left-3 top-2.5 text-slate-400" size={16}/><Input className="h-10 pl-9" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search programs"/></div>
    </div>
    <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Total programs" value={items.length} icon={BriefcaseBusiness} tone="blue"/><MetricCard label="Active programs" value={items.filter(program => (program.status || "Active") === "Active").length} icon={CheckCircle2} tone="green"/><MetricCard label="Inactive programs" value={items.filter(program => program.status === "Inactive").length} icon={Clock3} tone="amber"/></div>
    <Card className={SURFACE}>
      <CardHeader className="border-b bg-slate-50 py-3"><CardTitle className="text-base">{editingId ? "Edit Program" : "Create Program"}</CardTitle></CardHeader>
      <CardContent className="grid gap-4 p-5 md:grid-cols-2">
        <div><Label>Program code</Label><Input className="mt-1.5 h-10" value={form.code} onChange={event => setForm({...form, code:event.target.value})} placeholder="HAVEN"/></div>
        <div><Label>Program name</Label><Input className="mt-1.5 h-10" value={form.name} onChange={event => setForm({...form, name:event.target.value})}/></div>
        <div className="md:col-span-2"><Label>Description</Label><Input className="mt-1.5 h-10" value={form.description} onChange={event => setForm({...form, description:event.target.value})}/></div>

        <div className="md:col-span-2">
          <div className="flex items-center justify-between">
            <Label>Program Rubrics & Weighting</Label>
            <div className={`border px-2.5 py-1 text-xs font-semibold ${RADIUS.control} ${totalRubricWeight === 100 ? "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]" : "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]"}`}>
              Total weight: {totalRubricWeight}% {totalRubricWeight === 100 ? "\u2713" : "\u26a0"}
            </div>
          </div>
          <p className="mt-1 text-xs text-slate-500">Select rubrics from the shared library and assign each a weight. Selected rubric weights must total exactly 100% for this program.</p>
          <div className={`mt-2 space-y-2 border bg-white p-3 ${RADIUS.control}`}>
            {activeRubrics.length === 0 && <p className="p-1 text-sm text-slate-400">No active rubrics exist in the library yet. Add one under Rubrics first.</p>}
            {activeRubrics.map(rubric => {
              const selected = form.rubricCodes.includes(rubric.code);
              return <div key={rubric.code} className={`flex items-center gap-3 border p-2.5 transition ${RADIUS.control} ${selected ? "border-[#1B61C9] bg-[#1B61C9]/10" : "border-slate-200"}`}>
                <button type="button" onClick={() => toggleRubric(rubric.code)} className="flex-1 text-left"><strong>{rubric.code}</strong> {MIDDOT} {rubric.name}</button>
                {selected && <div className="flex items-center gap-1.5"><Input type="number" min="0" max="100" className="h-9 w-20" value={form.rubricWeights[rubric.code] ?? 0} onChange={e => updateRubricWeight(rubric.code, e.target.value)}/><span className="text-sm font-medium text-slate-500">%</span></div>}
              </div>;
            })}
          </div>
        </div>

        <div className="md:col-span-2">
          <Label>Score Classification Thresholds</Label>
          <p className="mt-1 text-xs text-slate-500">Program-configurable cutoffs (soft guardrail {EMDASH} never blocks QA Lead discretion). Locked/snapshotted onto each evaluation at submission {EMDASH} editing these never changes historical evaluations.</p>
          <div className="mt-2 grid gap-2.5 sm:grid-cols-3">
            {["meets", "medium", "high"].map(key => {
              const t = form.classificationThresholds.find(x => x.key === key);
              return <div key={key} className={`border p-2.5 ${RADIUS.control} ${t?.tone || ""}`}>
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase"><span className={`h-2 w-2 rounded-full ${t?.dot}`}/>{t?.label}</div>
                <div className="mt-2 flex items-center gap-1.5"><Input type="number" min="0" max="100" className="h-9 w-20 bg-white" value={t?.min ?? 0} onChange={e => updateThreshold(key, e.target.value)}/><span className="text-sm font-medium">% and above</span></div>
              </div>;
            })}
          </div>
          <p className="mt-2 text-xs text-slate-500">Critical is automatically anything below the High cutoff. Cutoffs must be strictly descending (Meets &gt; Medium &gt; High &gt; 0).</p>
        </div>

        <div><Label>Red Flags</Label><div className={`mt-1.5 space-y-1.5 border p-2.5 ${RADIUS.control}`}>{activeFlags.filter(flag => flag.type === "Red Flag").map(flag => <button type="button" key={flag.code} onClick={() => toggleFlagValue(flag.code)} className={`block w-full border p-2 text-left text-sm ${RADIUS.control} ${form.flagCodes.includes(flag.code) ? "border-[#FF9500] bg-[#FF9500]/10" : "border-slate-200"}`}><strong>{flag.code}</strong> {MIDDOT} {flag.name}</button>)}</div></div>
        <div><Label>Critical Failures</Label><div className={`mt-1.5 space-y-1.5 border p-2.5 ${RADIUS.control}`}>{activeFlags.filter(flag => flag.type === "Critical Failure").map(flag => <button type="button" key={flag.code} onClick={() => toggleFlagValue(flag.code)} className={`block w-full border p-2 text-left text-sm ${RADIUS.control} ${form.flagCodes.includes(flag.code) ? "border-[#5856D6] bg-[#5856D6]/10" : "border-slate-200"}`}><strong>{flag.code}</strong> {MIDDOT} {flag.name}</button>)}</div></div>
        {editingId && <div><Label>Status</Label><Select value={form.status} onValueChange={status => setForm({...form,status})}><SelectTrigger className="mt-1.5 h-10"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></div>}
        {message && <div role="alert" aria-live="polite" className={`md:col-span-2 border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}
        <div className="md:col-span-2 flex justify-end gap-2">{editingId && <Button variant="outline" onClick={reset}>Cancel</Button>}<Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={saveProgram}><Save size={15}/>{editingId ? "Save changes" : "Create program"}</Button></div>
      </CardContent>
    </Card>
    <div className="grid gap-3 lg:grid-cols-2">
      {filteredPrograms.map(program => <Card key={program.id} className={SURFACE}><CardContent className="p-4">
        <div className="flex justify-between gap-3"><div><Badge>{program.code}</Badge><Badge className={`ml-2 ${statusStyle(program.status || "Active")}`}>{program.status || "Active"}</Badge><h3 className="mt-2 text-base font-bold">{program.name}</h3><p className="text-sm text-slate-500">{program.description}</p></div><div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => editProgram(program)}>Edit</Button><Button size="sm" variant="outline" className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={() => setPendingDelete(program)}>Delete</Button></div></div>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-3"><div className={`bg-[#1B61C9]/10 p-2.5 ${RADIUS.control}`}><strong>{program.rubricCodes?.length || 0}</strong><p className="text-xs">Rubrics (100% weighted)</p></div><div className={`bg-[#FF9500]/10 p-2.5 ${RADIUS.control}`}><strong>{(program.flagCodes || []).filter(code => flags.find(flag => flag.code === code)?.type === "Red Flag").length}</strong><p className="text-xs">Red Flags</p></div><div className={`bg-[#5856D6]/10 p-2.5 ${RADIUS.control}`}><strong>{(program.flagCodes || []).filter(code => flags.find(flag => flag.code === code)?.type === "Critical Failure").length}</strong><p className="text-xs">Critical Failures</p></div></div>
        <div className="mt-3 flex flex-wrap gap-2">
          {(program.classificationThresholds || DEFAULT_CLASSIFICATION_THRESHOLDS).map(t => <span key={t.key} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${t.tone}`}><span className={`h-1.5 w-1.5 rounded-full ${t.dot}`}/>{t.label} {t.key === "critical" ? `< ${(program.classificationThresholds || DEFAULT_CLASSIFICATION_THRESHOLDS).find(x=>x.key==="high")?.min}%` : `\u2265 ${t.min}%`}</span>)}
        </div>
      </CardContent></Card>)}
    </div>
    {pendingDeactivate && <Modal title="Deactivate program?" onClose={() => setPendingDeactivate(null)}>
      <div className={`border border-[#FF9500]/30 bg-[#FF9500]/10 p-3.5 text-sm text-[#8A5200] ${RADIUS.panel}`}><p className="font-semibold">{pendingDeactivate.existing.name}</p><p className="mt-1">{pendingDeactivate.existing.name} will be unavailable for new evaluations until reactivated.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setPendingDeactivate(null)}>Cancel</Button><Button className="bg-[#FF9500] hover:bg-[#CC7A00]" onClick={() => { commitUpdate(pendingDeactivate.existing, pendingDeactivate.nextProgram); setPendingDeactivate(null); }}>Deactivate program</Button></div>
    </Modal>}
    {pendingDelete && <Modal title="Delete program?" onClose={() => setPendingDelete(null)}>
      <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDelete.name}</p><p className="mt-1">Historical evaluations remain unchanged. It can be restored from Recently Deleted within 7 days.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setPendingDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDelete}><Trash2 size={15}/> Delete program</Button></div>
    </Modal>}
  </div>;
}

function RubricManagement({ items = [], setItems, onAudit }) {
  const toRows = list => list.map(r => ({ code: r.code, name: r.name, description: r.description || "", active: r.active !== false }));
  const [rows, setRows] = useState(() => toRows(items));
  const { pushToast } = useToast();

  useEffect(() => { setRows(toRows(items)); }, [items]);

  const updateRow = (code, field, value) => setRows(prev => prev.map(r => r.code === code ? { ...r, [field]: value } : r));
  const addRubric = () => { let n = 1; let code = `L${rows.length + n}`; while (rows.some(r => r.code === code)) { n++; code = `L${rows.length + n}`; } setRows(prev => [...prev, { code, name: "New Rubric", description: "", active: true }]); };
  const removeRubric = code => setRows(prev => prev.filter(r => r.code !== code));

  const saveAll = () => {
    const changes = [];
    rows.forEach(row => {
      const original = items.find(i => i.code === row.code);
      if (!original) { changes.push(`${row.code}: created`); return; }
      const diffs = [];
      if (original.name !== row.name) diffs.push(`name "${original.name}" to "${row.name}"`);
      if ((original.description || "") !== row.description) diffs.push("description updated");
      const originalActive = original.active !== false;
      if (originalActive !== row.active) diffs.push(`status ${originalActive ? "Active" : "Inactive"} to ${row.active ? "Active" : "Inactive"}`);
      if (diffs.length) changes.push(`${row.code}: ${diffs.join(", ")}`);
    });
    items.forEach(original => { if (!rows.some(r => r.code === original.code)) changes.push(`${original.code}: removed`); });
    setItems(rows.map(r => ({ code: r.code, name: r.name.trim(), description: r.description.trim(), active: r.active })));
    onAudit({ entityType: "Rubric Configuration", entityId: "Rubric Library", action: "Rubric Configuration Updated", details: changes.length ? changes.join(" | ") : "Rubric configuration saved without field changes." });
    pushToast("Rubric configuration saved successfully.", "success");
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">Rubric Management</h2><p className="mt-1 text-sm text-slate-500">Maintain the shared rubric library. Weight percentages are assigned per program in Program Management {EMDASH} not here.</p></div>
      <Button variant="outline" onClick={addRubric}><Plus size={15}/> Add rubric</Button>
    </div>
    <div className={`overflow-hidden border border-slate-200 bg-white ${RADIUS.panel}`}><div className="overflow-x-auto"><table className="w-full text-[13px]"><thead className="border-b border-slate-200 bg-slate-50 text-slate-500"><tr className="text-left text-[11px] font-semibold uppercase tracking-wide"><th className="px-3 py-2">Code</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Description</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Actions</th></tr></thead><tbody>
      {rows.map(row => <tr key={row.code} className="border-b border-slate-100 bg-white last:border-0">
        <td className="px-3 py-1.5 font-semibold align-top">{row.code}</td>
        <td className="px-3 py-1.5"><Input value={row.name} onChange={e => updateRow(row.code, "name", e.target.value)} /></td>
        <td className="px-3 py-1.5"><Input value={row.description} onChange={e => updateRow(row.code, "description", e.target.value)} placeholder="Optional description" /></td>
        <td className="px-3 py-1.5"><Select value={row.active ? "Active" : "Inactive"} onValueChange={v => updateRow(row.code, "active", v === "Active")}><SelectTrigger className="w-32"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" aria-label={`Remove ${row.code}`} className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={() => removeRubric(row.code)}><Trash2 size={14}/></Button></td>
      </tr>)}
    </tbody></table></div></div>
    <div className="flex justify-end"><Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={saveAll}><Save size={15}/> Save Changes</Button></div>
  </div>;
}
function CareNavigatorManagement({ items, setItems, programs = [], evaluations = [], onAudit }) {
  const programOptions = programs.filter(p => (p.status || "Active") === "Active").map(p => p.name);
  const blank = { name: "", programs: [], status: "Active" };
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [pendingBulk, setPendingBulk] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importPreview, setImportPreview] = useState(null);
  const { pushToast } = useToast();

  const filtered = useMemo(() => items.filter(c => `${c.name} ${(c.programs||[]).join(" ")} ${c.status}`.toLowerCase().includes(query.toLowerCase())), [items, query]);
  const toggleProgram = program => setForm(f => ({ ...f, programs: f.programs.includes(program) ? f.programs.filter(p=>p!==program) : [...f.programs, program] }));
  const reset = () => { setForm(blank); setEditingId(null); setMessage(""); };
  const edit = cn => { setEditingId(cn.id); setForm({ name: cn.name, programs: [...(cn.programs||[])], status: cn.status }); setMessage(""); };
  const isReferenced = cn => evaluations.some(e => e.cn === cn.name);

  const save = () => {
    const name = form.name.trim();
    if (!name || form.programs.length === 0) return;
    if (editingId) {
      const existing = items.find(c=>c.id===editingId);
      setItems(prev=>prev.map(c=>c.id===editingId?{...c,name,programs:[...form.programs],status:form.status}:c));
      onAudit({ entityType: "Care Navigator", entityId: String(editingId), action: "Care Navigator Updated", details: `${existing?.name||name}; programs ${form.programs.join(", ")}; status ${existing?.status||"Active"} to ${form.status}.` });
      pushToast(`${name} updated successfully.`, "success");
    } else {
      const created = { id: Date.now(), name, programs: [...form.programs], status: "Active" };
      setItems(prev=>[...prev, created]);
      onAudit({ entityType: "Care Navigator", entityId: String(created.id), action: "Care Navigator Created", details: `${name}; programs ${form.programs.join(", ")}; status Active.` });
      pushToast(`${name} created successfully.`, "success");
    }
    reset();
  };
  const requestDelete = cn => {
    if (isReferenced(cn)) { setMessage(`${cn.name} has evaluation history and cannot be deleted. Deactivate instead.`); return; }
    setPendingDelete(cn);
  };
  const confirmDelete = () => { if (!pendingDelete) return; const deleted = pendingDelete; setItems(prev=>prev.filter(c=>c.id!==deleted.id)); onAudit({ entityType: "Care Navigator", entityId: String(deleted.id), action: "Care Navigator Deleted", details: `${deleted.name} removed from Care Navigator Management.` }); pushToast(`${deleted.name} deleted.`, "success"); if (editingId===deleted.id) reset(); setPendingDelete(null); };

  const selectedCNs = filtered.filter(c => selected.has(c.id));
  const bulkEligible = action => selectedCNs.filter(c => c.status !== (action === "activate" ? "Active" : "Inactive"));
  const confirmBulk = () => {
    if (!pendingBulk) return;
    const ids = bulkEligible(pendingBulk.action).map(c => c.id);
    const nextStatus = pendingBulk.action === "activate" ? "Active" : "Inactive";
    setItems(prev => prev.map(c => ids.includes(c.id) ? { ...c, status: nextStatus } : c));
    ids.forEach(id => { const c = items.find(x => x.id === id); onAudit({ entityType: "Care Navigator", entityId: String(id), action: "Care Navigator Updated", details: `${c?.name}; status ${c?.status || "Active"} to ${nextStatus} (bulk action).` }); });
    pushToast(`${ids.length} Care Navigator${ids.length === 1 ? "" : "s"} ${nextStatus === "Active" ? "activated" : "deactivated"}.`, "success");
    setSelected(new Set());
    setPendingBulk(null);
  };

  const buildImportPreview = rows => {
    const lookup = buildProgramLookup(programs.filter(p => (p.status || "Active") === "Active"));
    const seenNames = new Set();
    return rows.map(row => {
      const name = (row.name || row.Name || "").trim();
      const { resolved, unresolved } = resolveProgramTokens(row.programs || row.Programs || "", lookup);

      if (!name) return { status: "skip", label: "(blank row)", reason: "Missing name." };
      const nameKey = name.toLowerCase();
      if (seenNames.has(nameKey)) return { status: "skip", label: name, reason: "Duplicate name within this CSV file." };
      seenNames.add(nameKey);

      const existing = items.find(c => c.name.toLowerCase() === nameKey);
      if (existing) {
        const merged = Array.from(new Set([...(existing.programs || []), ...resolved]));
        const willChange = merged.length !== (existing.programs || []).length;
        return { status: "merge", label: `${existing.name} (existing)`, reason: willChange ? `Will merge in: ${resolved.filter(p => !(existing.programs || []).includes(p)).join(", ") || "no new programs"}${unresolved.length ? ` (unmatched: ${unresolved.join(", ")})` : ""}` : "Already has all listed programs — no change.", _existingId: existing.id, _mergedPrograms: merged };
      }
      if (resolved.length === 0) return { status: "skip", label: name, reason: unresolved.length ? `No program matched (unmatched: ${unresolved.join(", ")}).` : "At least one program is required." };
      return { status: "create", label: name, reason: `Programs: ${resolved.join(", ")}${unresolved.length ? ` (unmatched: ${unresolved.join(", ")})` : ""}`, _name: name, _programs: resolved };
    });
  };
  const commitImport = () => {
    if (!importPreview) return;
    const creates = importPreview.rows.filter(r => r.status === "create");
    const merges = importPreview.rows.filter(r => r.status === "merge" && r._mergedPrograms.length !== (items.find(c => c.id === r._existingId)?.programs || []).length);
    const newCNs = creates.map(r => ({ id: Date.now() + Math.random(), name: r._name, programs: r._programs, status: "Active" }));
    if (newCNs.length) {
      setItems(prev => [...prev, ...newCNs]);
      newCNs.forEach(c => onAudit({ entityType: "Care Navigator", entityId: String(c.id), action: "Care Navigator Created", details: `${c.name}; programs ${c.programs.join(", ")}; imported via CSV.` }));
    }
    merges.forEach(m => {
      setItems(prev => prev.map(c => c.id === m._existingId ? { ...c, programs: m._mergedPrograms } : c));
      onAudit({ entityType: "Care Navigator", entityId: String(m._existingId), action: "Care Navigator Updated", details: `Programs merged via CSV import: ${m._mergedPrograms.join(", ")}.` });
    });
    pushToast(`${newCNs.length} created, ${merges.length} merged, ${importPreview.rows.length - newCNs.length - merges.length} skipped.`, "success");
    setImportPreview(null);
    setImportOpen(false);
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between"><div><Badge className={WORKSPACE_BADGE}>Administrator module</Badge><h2 className="mt-2 text-xl font-bold">Care Navigator Management</h2><p className="mt-1 text-sm text-slate-500">Create profiles, assign programs and manage availability for new evaluations.</p></div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setImportOpen(true)}><Upload size={15}/> Import CSV</Button>
        <div className="relative w-full lg:w-64"><Search className="absolute left-3 top-2.5 text-slate-400" size={16}/><Input className="h-10 bg-white pl-9" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search Care Navigators"/></div>
      </div>
    </div>
    <Card className={SURFACE}><CardHeader className="border-b bg-slate-50 py-3"><CardTitle className="text-base">{editingId?"Edit Care Navigator":"Add Care Navigator"}</CardTitle></CardHeader><CardContent className="grid gap-4 p-5 md:grid-cols-2"><div><Label>Care Navigator name</Label><Input className="mt-1.5 h-10" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Enter full name"/></div><div><Label>Programs</Label><div className={`mt-1.5 flex min-h-10 flex-wrap gap-1.5 border bg-white p-2 ${RADIUS.control}`}>{programOptions.length===0 && <p className="p-1 text-sm text-slate-400">No active programs exist yet. Create one under Program Management first.</p>}{programOptions.map(program=><button type="button" key={program} onClick={()=>toggleProgram(program)} className={`border px-3 py-1.5 text-sm font-medium transition ${RADIUS.control} ${form.programs.includes(program)?"border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9]":"border-slate-200 text-slate-600 hover:border-[#1B61C9]/40"}`}>{form.programs.includes(program)?"\u2713 ":""}{program}</button>)}</div></div>{editingId&&<div className="md:col-span-2"><Label>Profile status</Label><div className="mt-1.5 grid gap-2.5 sm:grid-cols-2"><button type="button" onClick={()=>setForm({...form,status:"Active"})} className={`${RADIUS.panel} border p-3.5 text-left transition ${form.status==="Active"?"border-[#34C759] bg-[#34C759]/10 ring-2 ring-[#34C759]/20":"border-slate-200 hover:border-[#34C759]/50"}`}><p className="font-semibold text-[#1F8B3B]">Active</p><p className="mt-1 text-xs text-slate-500">Available in new evaluation forms.</p></button><button type="button" onClick={()=>setForm({...form,status:"Inactive"})} className={`${RADIUS.panel} border p-3.5 text-left transition ${form.status==="Inactive"?"border-slate-500 bg-slate-100 ring-2 ring-slate-200":"border-slate-200 hover:border-slate-400"}`}><p className="font-semibold text-slate-700">Inactive</p><p className="mt-1 text-xs text-slate-500">Hidden from new evaluations; history stays intact.</p></button></div></div>}{message&&<div role="alert" aria-live="polite" className={`md:col-span-2 border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 text-sm text-[#8A5200] ${RADIUS.panel}`}>{message}</div>}<div className="md:col-span-2 flex justify-end gap-2">{editingId&&<Button variant="outline" onClick={reset}><X size={15}/> Cancel</Button>}<Button className="bg-[#1B61C9] hover:bg-[#164E9E]" onClick={save} disabled={!form.name.trim()||form.programs.length===0}>{editingId?<><Save size={15}/> Save changes</>:<><Plus size={15}/> Add Care Navigator</>}</Button></div></CardContent></Card>

    <BulkActionBar count={selected.size} onClear={() => setSelected(new Set())} actions={[
      { key: "bulk-activate", label: "Activate", icon: CheckCircle2, className: "border-[#34C759]/40 text-[#1F8B3B]", disabledReason: bulkEligible("activate").length === 0 ? "Selection has no eligible Inactive Care Navigators." : null, onClick: () => setPendingBulk({ action: "activate" }) },
      { key: "bulk-deactivate", label: "Deactivate", icon: AlertTriangle, className: "border-[#FF9500]/40 text-[#B85E00]", disabledReason: bulkEligible("deactivate").length === 0 ? "Selection has no eligible Active Care Navigators." : null, onClick: () => setPendingBulk({ action: "deactivate" }) },
    ]}/>

    <DataTable
      selectable
      selectedIds={selected}
      onSelectionChange={setSelected}
      columns={[
        { key: "name", label: "Care Navigator", sortable: true },
        { key: "programs", label: "Programs" },
        { key: "status", label: "Status", sortable: true },
        { key: "actions", label: "Actions", className: "text-right" },
      ]}
      rows={filtered}
      pageSize={8}
      initialSort={{ key: "name", dir: "asc" }}
      emptyMessage="No Care Navigators match your search."
      renderRow={(c, { checkboxCell }) => <tr key={c.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#1B61C9]/5">
        {checkboxCell}
        <td className="px-3 py-1.5 font-semibold">{c.name}</td>
        <td className="px-3 py-1.5">{(c.programs||[]).map(p=><Badge key={p} variant="outline" className="mr-1">{p}</Badge>)}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(c.status)}>{c.status}</Badge></td>
        <td className="px-3 py-1.5"><div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={()=>edit(c)}><Pencil size={14}/> Edit</Button><Button size="sm" variant="outline" className="border-[#FF3B30]/40 text-[#FF3B30] hover:bg-[#FF3B30]/10" onClick={()=>requestDelete(c)}><Trash2 size={14}/> Delete</Button></div></td>
      </tr>}
    />
    {pendingDelete && <Modal title="Delete Care Navigator?" onClose={() => setPendingDelete(null)}>
      <div className={`border border-[#FF3B30]/30 bg-[#FF3B30]/10 p-3.5 text-sm text-[#D70015] ${RADIUS.panel}`}><p className="font-semibold">{pendingDelete.name}</p><p className="mt-1">This removes the profile from Care Navigator Management. This is only offered for CNs with no evaluation history.</p></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={()=>setPendingDelete(null)}>Cancel</Button><Button className="bg-[#FF3B30] hover:bg-[#D70015]" onClick={confirmDelete}><Trash2 size={15}/> Delete</Button></div>
    </Modal>}
    {pendingBulk && <Modal title={`${pendingBulk.action === "activate" ? "Activate" : "Deactivate"} selected Care Navigators?`} onClose={() => setPendingBulk(null)}>
      <div className={`border p-3.5 text-sm ${RADIUS.panel} ${pendingBulk.action === "activate" ? "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]" : "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#8A5200]"}`}>
        <p className="font-semibold">{bulkEligible(pendingBulk.action).length} Care Navigator{bulkEligible(pendingBulk.action).length === 1 ? "" : "s"} will be {pendingBulk.action === "activate" ? "activated" : "deactivated"}.</p>
        <div className="mt-2 max-h-32 overflow-y-auto text-xs">{bulkEligible(pendingBulk.action).map(c => <div key={c.id}>{c.name}</div>)}</div>
      </div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setPendingBulk(null)}>Cancel</Button><Button className={pendingBulk.action === "activate" ? "bg-[#34C759] hover:bg-[#28A745]" : "bg-[#FF9500] hover:bg-[#CC7A00]"} onClick={confirmBulk}>Confirm</Button></div>
    </Modal>}
    {importOpen && <CsvImportModal title="Import Care Navigators from CSV" templateColumns={["name", "programs (name or code, semicolon-separated)"]} onImport={rows => { setImportPreview({ rows: buildImportPreview(rows) }); setImportOpen(false); }} onClose={() => setImportOpen(false)}/>}
    {importPreview && <ImportPreviewModal title="Review Care Navigator Import" rows={importPreview.rows} onConfirm={commitImport} onClose={() => setImportPreview(null)}/>}
  </div>;
}

function CommandPalette({ open, onClose, user, data, roleNav, onNavigate, onOpenEvaluation }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef(null);
  useEffect(() => { if (open) { setQuery(""); const t = setTimeout(() => inputRef.current?.focus(), 30); return () => clearTimeout(t); } }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = e => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;

  const q = query.trim().toLowerCase();
  const navMatches = q ? roleNav.filter(([, label]) => label.toLowerCase().includes(q)) : roleNav;
  const scopedEvaluations = scopeEvaluationsToUser(data.evaluations || [], user);
  const evalMatches = q ? scopedEvaluations.filter(e => `${e.id} ${e.cn || ""} ${e.mrn || ""}`.toLowerCase().includes(q)).slice(0, 6) : [];
  const isAdmin = user.role === "Administrator";
  const userMatches = isAdmin && q ? (data.users || []).filter(u => `${u.name} ${u.email}`.toLowerCase().includes(q)).slice(0, 5) : [];
  const cnMatches = isAdmin && q ? (data.careNavigators || []).filter(c => c.name.toLowerCase().includes(q)).slice(0, 5) : [];
  const programMatches = isAdmin && q ? (data.programs || []).filter(p => `${p.code} ${p.name}`.toLowerCase().includes(q)).slice(0, 5) : [];
  const flagMatches = isAdmin && q ? (data.flags || []).filter(f => `${f.code} ${f.name}`.toLowerCase().includes(q)).slice(0, 5) : [];
  const hasResults = navMatches.length || evalMatches.length || userMatches.length || cnMatches.length || programMatches.length || flagMatches.length;
  const go = section => { onNavigate(section); onClose(); };
  const Section = ({ label, children }) => <div className="mb-2 last:mb-0"><p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>{children}</div>;

  return <div className="fixed inset-0 z-[200] flex justify-center bg-slate-950/50 p-4 pt-[12vh]" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div role="dialog" aria-modal="true" aria-label="Global search" className="h-fit w-full max-w-xl overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xl">
      <div className="flex items-center gap-2.5 border-b border-slate-100 px-4 py-3">
        <Search size={17} className="shrink-0 text-slate-400"/>
        <input ref={inputRef} value={query} onChange={e => setQuery(e.target.value)} placeholder="Search evaluations, sections, records..." className="h-6 flex-1 border-0 bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400"/>
        <kbd className="shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">ESC</kbd>
      </div>
      <div className="max-h-[60vh] overflow-y-auto p-2">
        {!hasResults && <p className="p-8 text-center text-sm text-slate-400">No matches{query ? ` for "${query}"` : ""}.</p>}
        {navMatches.length > 0 && <Section label="Go to">
          {navMatches.map(([id, label, Icon]) => <button type="button" key={id} onClick={() => go(id)} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-slate-700 transition hover:bg-[#1B61C9]/10 hover:text-[#1B61C9]"><Icon size={15}/> {label}</button>)}
        </Section>}
        {evalMatches.length > 0 && <Section label="Evaluations">
          {evalMatches.map(e => <button type="button" key={e.id} onClick={() => { onOpenEvaluation(e); onClose(); }} className="flex w-full items-center justify-between gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition hover:bg-[#1B61C9]/10">
            <span><span className="font-semibold text-[#1B61C9]">{e.id}</span> <span className="text-slate-500">{MIDDOT} {e.cn || EMDASH} {MIDDOT} {e.mrn || EMDASH}</span></span>
            <Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge>
          </button>)}
        </Section>}
        {userMatches.length > 0 && <Section label="Users">
          {userMatches.map(u => <button type="button" key={u.id} onClick={() => go("users")} className="flex w-full items-center justify-between gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition hover:bg-[#5856D6]/10">
            <span className="font-medium">{u.name} <span className="text-xs text-slate-400">{u.email}</span></span>
            <Badge variant="outline">{u.role}</Badge>
          </button>)}
        </Section>}
        {cnMatches.length > 0 && <Section label="Care Navigators">
          {cnMatches.map(c => <button type="button" key={c.id} onClick={() => go("care-navigators")} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition hover:bg-[#1B61C9]/10">{c.name}</button>)}
        </Section>}
        {programMatches.length > 0 && <Section label="Programs">
          {programMatches.map(p => <button type="button" key={p.id} onClick={() => go("programs")} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition hover:bg-[#1B61C9]/10"><strong>{p.code}</strong> {MIDDOT} {p.name}</button>)}
        </Section>}
        {flagMatches.length > 0 && <Section label="Flags">
          {flagMatches.map(f => <button type="button" key={f.id} onClick={() => go("flags")} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition hover:bg-[#1B61C9]/10"><strong>{f.code}</strong> {MIDDOT} {f.name}</button>)}
        </Section>}
      </div>
    </div>
  </div>;
}
const SIDEBAR_COLLAPSE_KEY = "carenetwork-qa-sidebar-collapsed";
const SIDEBAR_AUTO_COLLAPSE_SECTIONS = ["reports", "all-evaluations", "report-management", "audit"];
const SIDEBAR_MANUAL_KEY = "carenetwork-qa-sidebar-manual-override";

function AppShell({ user, section, setSection, onSignOut, notifications = [], onMarkNotificationRead, onMarkAllNotificationsRead, onOpenSearch, children }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1"; } catch { return false; }
  });
  const hasManualOverride = () => { try { return window.localStorage.getItem(SIDEBAR_MANUAL_KEY) === "1"; } catch { return false; } };
  useEffect(() => {
    if (hasManualOverride()) return;
    setCollapsed(SIDEBAR_AUTO_COLLAPSE_SECTIONS.includes(section));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);
  const toggleCollapsed = () => {
    try { window.localStorage.setItem(SIDEBAR_MANUAL_KEY, "1"); } catch {}
    setCollapsed(c => !c);
  };
  useEffect(() => {
    try { window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? "1" : "0"); } catch {}
  }, [collapsed]);

  const nav = navigation[user.role] || [];
  const current = nav.find(([id])=>id===section)?.[1] || "Workspace";
  const sidebarWidth = collapsed ? "w-16" : "w-60";

  const Sidebar = ({ forceExpanded = false }) => {
    const showLabels = forceExpanded || !collapsed;
    return <>
      <div className={`flex h-16 items-center gap-2.5 border-b border-slate-200 px-4 ${!showLabels && "justify-center px-0"}`}>
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-[#181D26] text-white"><ShieldCheck size={16}/></div>
        {showLabels && <div className="min-w-0"><p className="truncate text-sm font-bold text-slate-900">CARE NETWORK QA</p><p className="truncate text-[11px] text-slate-500">{APP_VERSION}</p></div>}
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {nav.map(([id,label,Icon])=>{
          const active = section===id;
          return <button type="button" key={id} title={!showLabels ? label : undefined} onClick={()=>{setSection(id);setMobileOpen(false)}} className={`flex w-full items-center gap-2.5 rounded-md border-l-2 px-2.5 py-1.5 text-[13px] font-medium transition ${!showLabels ? "justify-center" : ""} ${active?"border-[#1B61C9] bg-[#1B61C9]/10 text-[#1B61C9] font-semibold":"border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`}>
            <Icon size={16} className="shrink-0"/>{showLabels && <span className="truncate">{label}</span>}
          </button>;
        })}
      </nav>
      <div className="border-t border-slate-200 p-2">
        {showLabels ? <div className={`bg-slate-50 p-2.5 ${RADIUS.panel}`}>
          <p className="truncate text-[13px] font-semibold text-slate-900">{user.name}</p>
          <p className="truncate text-[11px] text-slate-500">{user.role}{PROGRAM_SCOPED_ROLES.includes(user.role) ? ` ${MIDDOT} ${(user.programs||[]).join(", ") || "No program"}` : ""}</p>
          <Button variant="ghost" size="sm" className="mt-1.5 w-full justify-center text-slate-600 hover:bg-white hover:text-slate-900" onClick={onSignOut}><LogOut size={14}/> Sign out</Button>
        </div> : <button type="button" title="Sign out" onClick={onSignOut} className="grid h-9 w-9 place-items-center rounded-md text-slate-500 hover:bg-slate-100"><LogOut size={16}/></button>}
      </div>
    </>;
  };

  return <div className="min-h-screen bg-white text-slate-900">
    <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[200] focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg">Skip to main content</a>
    <aside className={`fixed inset-y-0 left-0 hidden ${sidebarWidth} flex-col border-r border-slate-200 bg-white transition-[width] lg:flex`}><Sidebar/></aside>
    {mobileOpen&&<div className="fixed inset-0 z-50 lg:hidden"><button type="button" className="absolute inset-0 bg-slate-950/50" aria-label="Close menu" onClick={()=>setMobileOpen(false)}/><aside className="relative flex h-full w-64 flex-col border-r border-slate-200 bg-white"><Sidebar forceExpanded/></aside></div>}
    <main className={collapsed ? "lg:ml-16" : "lg:ml-60"}>
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xl">
        <div className="flex h-16 items-center justify-between px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="icon" className="lg:hidden" aria-label="Open menu" onClick={()=>setMobileOpen(true)}><Menu size={18}/></Button>
            <button type="button" title={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={toggleCollapsed} className="hidden h-8 w-8 place-items-center rounded-md text-slate-500 hover:bg-slate-100 lg:grid">
              {collapsed ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}
            </button>
            <div><h1 className="text-lg font-bold text-slate-900">{current}</h1><p className="text-xs text-slate-500">{user.role} workspace</p></div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onOpenSearch} aria-label="Open global search" className="hidden items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-500 transition hover:border-slate-300 hover:text-slate-700 sm:flex">
              <Search size={14}/> Search
              <kbd className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">{typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform || "") ? "\u2318K" : "Ctrl+K"}</kbd>
            </button>
            <button type="button" onClick={onOpenSearch} aria-label="Open global search" className="grid h-9 w-9 place-items-center rounded-md text-slate-500 hover:bg-slate-100 sm:hidden"><Search size={17}/></button>
            <NotificationBell user={user} notifications={notifications} onMarkRead={onMarkNotificationRead} onMarkAllRead={onMarkAllNotificationsRead} onViewAll={()=>setSection("notifications")}/>
            <Badge className={WORKSPACE_BADGE}>Role-based access</Badge>
          </div>
        </div>
      </header>
      <div id="main-content" className="mx-auto max-w-[1800px] p-4 lg:p-6"><AnimatePresence mode="wait"><motion.div key={section} initial={{opacity:0,y:6}} animate={{opacity:1,y:0}} exit={{opacity:0,y:-6}} transition={{duration:0.15}}>{children}</motion.div></AnimatePresence></div>
    </main>
  </div>;
}

function ReportDrillDownView({ groupLabel, evaluations = [], onOpen, onBack }) {
  return <div className={SPACE.sectionGap}>
    <Breadcrumbs items={[{ label: "Reports", onClick: onBack }, { label: groupLabel || "Drill-down" }]}/>
    <div className="flex items-center justify-between">
      <div><Badge className={WORKSPACE_BADGE}>Report drill-down</Badge><h2 className="mt-2 text-xl font-bold">{groupLabel || "Matching records"}</h2><p className="mt-1 text-sm text-slate-500">{evaluations.length} underlying evaluation{evaluations.length === 1 ? "" : "s"} for this report segment.</p></div>
      <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft size={15}/> Back to Reports</Button>
    </div>
    <DataTable
      columns={[
        { key: "id", label: "Evaluation", sortable: true },
        { key: "programName", label: "Program", sortable: true },
        { key: "cn", label: "Care Navigator", sortable: true },
        { key: "score", label: "Score", sortable: true },
        { key: "classification", label: "Classification" },
        { key: "status", label: "Status", sortable: true },
        { key: "updated", label: "Updated", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={evaluations}
      pageSize={10}
      initialSort={{ key: "updated", dir: "desc" }}
      emptyMessage="No matching evaluations."
      renderRow={e => <tr key={e.id} className="border-b border-slate-100 bg-white transition last:border-0 hover:bg-[#1B61C9]/5">
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{e.id}</td>
        <td className="px-3 py-1.5">{e.programName || e.programCode || EMDASH}</td>
        <td className="px-3 py-1.5">{e.cn || EMDASH}</td>
        <td className="px-3 py-1.5">{e.score}%</td>
        <td className="px-3 py-1.5"><ClassificationBadge classification={e.scoreClassification}/></td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={statusStyle(e.status)}>{e.status}</Badge></td>
        <td className="px-3 py-1.5">{e.updated}</td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" onClick={() => onOpen(e)}>View</Button></td>
      </tr>}
    />
  </div>;
}

const RECENTLY_DELETED_WINDOW_DAYS = 7;
function RecentlyDeletedView({ badgeLabel, subtitle, deletedRecords = [], onRestore }) {
  const now = Date.now();
  const msWindow = RECENTLY_DELETED_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const withinWindow = d => { const t = new Date(d.deletedAt).getTime(); return !Number.isNaN(t) && (now - t) <= msWindow; };
  const daysAgoLabel = iso => {
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return EMDASH;
    const days = Math.floor((now - t) / (24 * 60 * 60 * 1000));
    if (days <= 0) return "Today";
    if (days === 1) return "1 day ago";
    return `${days} days ago`;
  };
  const recoverable = deletedRecords.filter(d => !d.restoredAt && withinWindow(d)).sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt));
  const expiredCount = deletedRecords.filter(d => !d.restoredAt && !withinWindow(d)).length;
  const typeTone = type => type === "Evaluation" ? "border-[#1B61C9]/30 bg-[#1B61C9]/10 text-[#1B61C9]" : type === "Application User" ? "border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6]" : "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]";
  return <div className={SPACE.sectionGap}>
    <div><Badge className={WORKSPACE_BADGE}>{badgeLabel}</Badge><h2 className="mt-2 text-xl font-bold">Recently Deleted</h2><p className="mt-1 text-sm text-slate-500">{subtitle}</p></div>
    <div className={`border border-slate-200 bg-slate-50 p-3 text-xs text-slate-500 ${RADIUS.panel}`}>
      Deleted records are recoverable here for {RECENTLY_DELETED_WINDOW_DAYS} days. They remain stored permanently in the backend, but are no longer recoverable through this screen once the {RECENTLY_DELETED_WINDOW_DAYS}-day window has passed.
      {expiredCount > 0 ? ` ${expiredCount} older deleted record${expiredCount === 1 ? "" : "s"} ${expiredCount === 1 ? "is" : "are"} past the recovery window.` : ""}
    </div>
    <DataTable
      columns={[
        { key: "type", label: "Type", sortable: true },
        { key: "label", label: "Record" },
        { key: "deletedBy", label: "Deleted By", sortable: true },
        { key: "deletedAgo", label: "Deleted", sortable: true },
        { key: "action", label: "Action", className: "text-right" },
      ]}
      rows={recoverable.map(d => ({ ...d, deletedAgo: daysAgoLabel(d.deletedAt) }))}
      pageSize={10}
      initialSort={{ key: "deletedAgo", dir: "asc" }}
      emptyMessage="Nothing here is currently recoverable."
      renderRow={d => <tr key={d.id} className="border-b border-slate-100 bg-white last:border-0">
        <td className="px-3 py-1.5"><Badge variant="outline" className={typeTone(d.type)}>{d.type}</Badge></td>
        <td className="px-3 py-1.5 font-semibold">{d.label}</td>
        <td className="px-3 py-1.5">{d.deletedBy}</td>
        <td className="px-3 py-1.5 text-xs text-slate-500">{d.deletedAgo}</td>
        <td className="px-3 py-1.5 text-right"><Button size="sm" variant="outline" onClick={() => onRestore(d.id)}><RotateCcw size={14}/> Restore</Button></td>
      </tr>}
    />
  </div>;
}

function AdminAuditHistoryView({ auditEvents = [] }) {
  const [entityFilter, setEntityFilter] = useState("All");
  const [actionFilter, setActionFilter] = useState("All");
  const [actorFilter, setActorFilter] = useState("All");
  const [query, setQuery] = useState("");
  const { pushToast } = useToast();

  const entityTypes = ["All", ...Array.from(new Set(auditEvents.map(e => e.entityType)))];
  const actions = ["All", ...Array.from(new Set(auditEvents.filter(e => entityFilter === "All" || e.entityType === entityFilter).map(e => e.action)))];
  const actors = ["All", ...Array.from(new Set(auditEvents.map(e => e.actor)))];

  const filtered = auditEvents.filter(ev =>
    (entityFilter === "All" || ev.entityType === entityFilter) &&
    (actionFilter === "All" || ev.action === actionFilter) &&
    (actorFilter === "All" || ev.actor === actorFilter) &&
    (query.trim() === "" || `${ev.details} ${ev.entityId} ${ev.action} ${ev.actor}`.toLowerCase().includes(query.toLowerCase()))
  );

  const exportCSV = async () => {
    const columns = [
      { key: "timestamp", label: "Timestamp" }, { key: "entityType", label: "Entity Type" }, { key: "entityId", label: "Entity ID" },
      { key: "action", label: "Action" }, { key: "actor", label: "Actor" }, { key: "role", label: "Role" }, { key: "details", label: "Details" },
    ];
    const result = await exportCSVWithFallback(`audit-history-${Date.now()}.csv`, toCSV(filtered, columns));
    if (!result.ok) { pushToast("Export failed — download, new tab, and clipboard were all blocked.", "error"); return; }
    const label = result.method === "download" ? "downloaded" : result.method === "newtab" ? "opened in a new tab" : "copied to your clipboard";
    pushToast(`${filtered.length} audit event${filtered.length === 1 ? "" : "s"} ${label}.`, "success");
  };

  const entityTone = entityType => {
    if (entityType === "Evaluation") return "border-[#1B61C9]/30 bg-[#1B61C9]/10 text-[#1B61C9]";
    if (entityType === "Application User") return "border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6]";
    if (entityType === "Program") return "border-[#34C759]/30 bg-[#34C759]/10 text-[#1F8B3B]";
    if (entityType === "Flag Definition") return "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]";
    if (entityType === "Rubric Configuration") return "border-[#FFCC00]/40 bg-[#FFCC00]/10 text-[#8A6D00]";
    if (entityType === "Care Navigator") return "border-slate-200 bg-slate-100 text-slate-600";
    if (entityType === "Recurrence Case") return "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B85E00]";
    return "border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#D70015]";
  };

  return <div className={SPACE.sectionGap}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <Badge className={WORKSPACE_BADGE}>Administrator module</Badge>
        <h2 className="mt-2 text-xl font-bold">Audit History</h2>
        <p className="mt-1 text-sm text-slate-500">Full, unrestricted history across every entity type {EMDASH} evaluations, users, programs, flags, rubrics, Care Navigators and report configurations. Retention is permanent.</p>
      </div>
      <Button variant="outline" size="sm" onClick={exportCSV}><FileSpreadsheet size={15}/> Export CSV</Button>
    </div>

    <div className="grid gap-4 md:grid-cols-3"><MetricCard label="Total audit events" value={auditEvents.length} icon={History}/><MetricCard label="Entity types tracked" value={entityTypes.length - 1} icon={ListFilter} tone="violet"/><MetricCard label="Matching current filters" value={filtered.length} icon={Search} tone="green"/></div>

    <div className="grid gap-2 md:grid-cols-4">
      <div className="relative md:col-span-1"><Search className="absolute left-3 top-2.5 text-slate-400" size={16}/><Input className="h-10 bg-white pl-9" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search details"/></div>
      <Select value={entityFilter} onValueChange={v => { setEntityFilter(v); setActionFilter("All"); }}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{entityTypes.map(t => <SelectItem key={t} value={t}>{t === "All" ? "All entity types" : t}</SelectItem>)}</SelectContent></Select>
      <Select value={actionFilter} onValueChange={setActionFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{actions.map(a => <SelectItem key={a} value={a}>{a === "All" ? "All actions" : a}</SelectItem>)}</SelectContent></Select>
      <Select value={actorFilter} onValueChange={setActorFilter}><SelectTrigger className="h-10 bg-white"><SelectValue/></SelectTrigger><SelectContent>{actors.map(a => <SelectItem key={a} value={a}>{a === "All" ? "All actors" : a}</SelectItem>)}</SelectContent></Select>
    </div>

    <DataTable
      columns={[
        { key: "timestamp", label: "Timestamp", sortable: true },
        { key: "entityType", label: "Entity Type", sortable: true },
        { key: "entityId", label: "Entity ID", sortable: true },
        { key: "action", label: "Action", sortable: true },
        { key: "actor", label: "Actor", sortable: true },
        { key: "details", label: "Details" },
      ]}
      rows={filtered}
      pageSize={12}
      initialSort={{ key: "timestamp", dir: "desc" }}
      emptyMessage="No audit events match the selected filters."
      renderRow={ev => <tr key={ev.id} className="border-b border-slate-100 bg-white last:border-0 hover:bg-slate-50">
        <td className="px-3 py-1.5 text-xs text-slate-500 whitespace-nowrap">{ev.timestamp}</td>
        <td className="px-3 py-1.5"><Badge variant="outline" className={entityTone(ev.entityType)}>{ev.entityType}</Badge></td>
        <td className="px-3 py-1.5 font-semibold text-[#1B61C9]">{ev.entityId}</td>
        <td className="px-3 py-1.5">{ev.action}</td>
        <td className="px-3 py-1.5">{ev.actor}<span className="ml-1 text-xs text-slate-400">({ev.role})</span></td>
        <td className="px-3 py-1.5 max-w-md text-sm text-slate-600">{ev.details}</td>
      </tr>}
    />
  </div>;
}
