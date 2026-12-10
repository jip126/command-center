// Minimal .xlsx writer (Office Open XML in a zip). Enough for report tables:
// text, dates and money cells with a currency format, bold headings and totals.
import { strToU8, zipSync } from 'fflate'
import { toDecimal } from './money'
import type { ReportTable } from './table'

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
   // Characters XML 1.0 does not allow.
   // eslint-disable-next-line no-control-regex
   .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')

function colName(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

export function sheetName(name: string, used: Set<string>): string {
  const base = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet'
  let out = base
  for (let i = 2; used.has(out.toLowerCase()); i++) out = `${base.slice(0, 28)} ${i}`
  used.add(out.toLowerCase())
  return out
}

// Style ids in styles.xml: 0 normal, 1 bold, 2 money, 3 bold money, 4 header (bold, bottom border).
function sheetXml(t: ReportTable): string {
  const rows: string[] = []
  let r = 1
  const cell = (ref: string, v: string | bigint | null, kind: string | undefined, bold: boolean) => {
    if (v === null || v === '') return bold ? `<c r="${ref}" s="1"/>` : ''
    if (typeof v === 'bigint' || kind === 'money') {
      const num = typeof v === 'bigint' ? toDecimal(v) : v
      if (/^-?\d+(\.\d+)?$/.test(num)) return `<c r="${ref}" s="${bold ? 3 : 2}"><v>${num}</v></c>`
    }
    return `<c r="${ref}" t="inlineStr"${bold ? ' s="1"' : ''}><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`
  }
  rows.push(`<row r="${r}"><c r="A${r}" t="inlineStr" s="1"><is><t>${esc(t.title)}</t></is></c></row>`)
  r++
  if (t.subtitle) { rows.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${esc(t.subtitle)}</t></is></c></row>`); r++ }
  r++
  rows.push(`<row r="${r}">${t.columns.map((c, i) => `<c r="${colName(i)}${r}" t="inlineStr" s="4"><is><t>${esc(c.header)}</t></is></c>`).join('')}</row>`)
  const headerRow = r
  r++
  for (const row of t.rows) {
    const bold = row.style === 'heading' || row.style === 'total' || row.style === 'subtotal'
    rows.push(`<row r="${r}">${row.cells.map((v, i) => cell(`${colName(i)}${r}`, v, t.columns[i]?.kind, bold)).join('')}</row>`)
    r++
  }
  if (t.note) { r++; rows.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${esc(t.note)}</t></is></c></row>`) }
  const cols = t.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? (c.kind === 'money' ? 16 : c.kind === 'date' ? 12 : 30)}" customWidth="1"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`
}

const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00;-&quot;$&quot;#,##0.00"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
</cellXfs></styleSheet>`

/** Builds an .xlsx workbook with one sheet per table. */
export function toXlsx(tables: { sheet: string; table: ReportTable }[]): Uint8Array {
  const used = new Set<string>()
  const names = tables.map((t) => sheetName(t.sheet, used))
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${
      names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${
      names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
      names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    }<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(styles),
  }
  tables.forEach((t, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(t.table)) })
  return zipSync(files, { level: 6 })
}
