/** Minimal production cron support: 5-field minute/hour/day/month/weekday expressions. */
const FIELD_RANGES = [[0,59],[0,23],[1,31],[1,12],[0,6]] as const

function parseField(field: string, min: number, max: number): Set<number> {
  const out = new Set<number>()
  for (const token of field.split(',')) {
    const segments = token.split('/')
    if (segments.length > 2 || segments.some(segment => segment.length === 0)) throw new Error('Invalid cron field syntax')
    const [base, stepRaw] = segments
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) throw new Error('Invalid cron step')
    let start = min, end = max
    if (base !== '*') {
      if (base.includes('-')) {
        const [a,b] = base.split('-').map(Number)
        if (!Number.isInteger(a)||!Number.isInteger(b)||a<min||b>max||a>b) throw new Error('Invalid cron range')
        start=a; end=b
      } else {
        const n=Number(base); if(!Number.isInteger(n)||n<min||n>max) throw new Error('Invalid cron value')
        start=n; end=stepRaw === undefined ? n : max
      }
    }
    for (let n=start;n<=end;n+=step) out.add(n)
  }
  return out
}

export function validateCron(expr: string): boolean {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return false
  try { parts.forEach((p,i)=>parseField(p,FIELD_RANGES[i][0],FIELD_RANGES[i][1])); return true } catch { return false }
}

function zonedParts(date: Date, formatter: Intl.DateTimeFormat) {
  const p=Object.fromEntries(formatter.formatToParts(date).map(x=>[x.type,x.value]))
  const weekdayMap:any={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6}
  return { year:Number(p.year), month:Number(p.month), day:Number(p.day), hour:Number(p.hour), minute:Number(p.minute), weekday:weekdayMap[p.weekday] as number }
}

export function nextCronOccurrence(expr:string,timeZone='UTC',from=new Date()):Date {
  const parts=expr.trim().split(/\s+/)
  if(parts.length!==5) throw new Error('Cron expression must have 5 fields')
  const sets=parts.map((p,i)=>parseField(p,FIELD_RANGES[i][0],FIELD_RANGES[i][1]))
  const [minutes,hours,days,months,weekdays]=sets
  const dayOfMonthWildcard = parts[2] === '*'
  const dayOfWeekWildcard = parts[4] === '*'
  if (!Intl.DateTimeFormat.supportedLocalesOf('en-US').length) throw new Error('Intl unavailable')
  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('en-US',{timeZone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',weekday:'short'})
    formatter.format(from)
  } catch { throw new Error('Invalid timezone') }
  let candidate = new Date(from.getTime()+60_000)
  candidate.setSeconds(0,0)
  const limit = 366*24*60
  for(let i=0;i<limit;i++,candidate=new Date(candidate.getTime()+60_000)){
    const z=zonedParts(candidate,formatter)
    const dayMatches = dayOfMonthWildcard
      ? weekdays.has(z.weekday)
      : dayOfWeekWildcard
        ? days.has(z.day)
        : days.has(z.day) || weekdays.has(z.weekday)
    if(minutes.has(z.minute)&&hours.has(z.hour)&&months.has(z.month)&&dayMatches) return candidate
  }
  throw new Error('No cron occurrence found in next 366 days')
}
