// Reads a trip receipt (hotel folio, airline itinerary, gas, rental car, meal...)
// and works out which kind of trip cost it is and which fields it fills.
// Runs in the browser on text from ocr.ts; the user checks the result.
import { findDate, parseReceipt } from './receipt'

export type TripCostKind = 'flight' | 'lodging' | 'meal' | 'ground' | 'other'
export type TripReceiptRead = {
  kind: TripCostKind
  amount: string | null
  date: string | null
  vendor: string
  description: string
  details: Record<string, string>
}

const has = (re: RegExp, s: string) => re.test(s)
const LODGING = /\b(hotel|inn|suites?|resort|motel|lodg(e|ing)|airbnb|vrbo|marriott|hilton|hampton|hyatt|holiday inn|best western|la quinta|courtyard|fairfield|residence inn|guest folio|folio|room (no|number|#|rate)|nights?\b|check[- ]?in|arrival date)/i
const FLIGHT = /\b(airlines?|airways|boarding pass|flight\s*(no|number|#)?\s*\d|itinerary|record locator|e-?ticket|delta|united|southwest|jetblue|frontier|spirit|alaska air|american airlines|allegiant)\b/i
const RENTAL = /\b(rental agreement|car rental|rent(al)?\s+car|enterprise|hertz|avis|budget|national car|alamo|thrifty|dollar rent|sixt|pick[- ]?up date|vehicle class)\b/i
const FUEL = /\b(gallons?|gal\b|unleaded|diesel|regular\s+\d|fuel|pump\s*#?\s*\d|price\/gal|shell|exxon|mobil|chevron|sunoco|circle k|speedway|marathon|racetrac|quiktrip|wawa|sheetz|pilot|love'?s|buc-?ee'?s|murphy usa)\b/i
const PARKING = /\b(parking|park\s*&\s*ride|toll|e-?zpass|sunpass|palmetto pass|garage)\b/i
const RIDE = /\b(uber|lyft|taxi|cab\b|transit|metro|amtrak|greyhound)\b/i
const MEAL = /\b(restaurant|cafe|café|grill|kitchen|diner|bistro|pizza|burger|taco|bbq|barbecue|steak|sushi|coffee|starbucks|chick-?fil-?a|mcdonald|wendy|subway|waffle house|cracker barrel|server|table\s*#?\s*\d|guests?\s*:?\s*\d|gratuity|tip\b|dine[- ]?in|take[- ]?out)\b/i

/** Which kind of trip cost a receipt is, from its text. */
export function guessKind(text: string): { kind: TripCostKind; ground?: 'rental' | 'fuel' | 'parking' | 'rideshare' } {
  if (has(FLIGHT, text)) return { kind: 'flight' }
  if (has(LODGING, text) && !has(MEAL, text.slice(0, 200))) return { kind: 'lodging' }
  if (has(RENTAL, text)) return { kind: 'ground', ground: 'rental' }
  if (has(FUEL, text)) return { kind: 'ground', ground: 'fuel' }
  if (has(RIDE, text)) return { kind: 'ground', ground: 'rideshare' }
  if (has(PARKING, text)) return { kind: 'ground', ground: 'parking' }
  if (has(MEAL, text)) return { kind: 'meal' }
  if (has(LODGING, text)) return { kind: 'lodging' }
  return { kind: 'other' }
}

/** The first date on a line matching `label`, or on the line after it. */
function dateNear(lines: string[], label: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    if (!label.test(lines[i])) continue
    const d = findDate(lines[i].replace(label, ' ')) ?? (lines[i + 1] ? findDate(lines[i + 1]) : null)
    if (d) return d
  }
  return null
}

/** Reads a receipt for a trip. Pass `kind` when the cost's kind is already known. */
export function readTripReceipt(text: string, kind?: TripCostKind): TripReceiptRead {
  const g = parseReceipt(text)
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const guess = guessKind(text)
  const k = kind ?? guess.kind
  const details: Record<string, string> = {}
  let description = ''
  if (k === 'lodging') {
    const inn = dateNear(lines, /\b(check[- ]?in|arriv(al|e)( date)?)\b/i)
    const out = dateNear(lines, /\b(check[- ]?out|depart(ure)?( date)?)\b/i)
    if (inn) details.check_in = inn
    if (out) details.check_out = out
  }
  if (k === 'flight') {
    const route = /\b([A-Z]{3})\s*(?:-|–|—|→|>|to)\s*([A-Z]{3})\b/.exec(text)
    if (route) { details.from = route[1]; details.to = route[2] }
    const conf = /\b(?:confirmation|conf\.?|record locator|booking (?:ref(?:erence)?|code)|pnr)\s*(?:no\.?|number|code|#)?\s*[:#]?\s*([A-Z0-9]{5,8})\b/i.exec(text)
    if (conf) details.confirmation = conf[1].toUpperCase()
    const dep = dateNear(lines, /\b(depart(s|ure|ing)?|outbound)\b/i)
    const ret = dateNear(lines, /\b(return(s|ing)?|inbound)\b/i)
    if (dep) details.departs = dep
    if (ret && ret !== dep) details.returns = ret
  }
  if (k === 'ground') {
    const type = guess.ground ?? 'rental'
    details.type = type
    if (type === 'rental') {
      const up = dateNear(lines, /\b(pick[- ]?up|date out|out date|rental date)\b/i)
      const off = dateNear(lines, /\b(return(ed)?|drop[- ]?off|date in|in date)\b/i)
      if (up) details.pick_up = up
      if (off) details.drop_off = off
    }
  }
  if (k === 'other') description = g.vendor
  // The date charged: hotels and rental cars charge at check-out or drop-off; otherwise the receipt's date.
  const date = (k === 'lodging' ? details.check_out : k === 'ground' && details.type === 'rental' ? details.drop_off : null) ?? g.date ?? null
  return { kind: k, amount: g.total, date, vendor: g.vendor, description, details }
}
