// PDF rendering for report tables, loaded only when someone exports a PDF.
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces'
import { display, type ReportTable } from './table'

const ink = '#1f2937'
const muted = '#6b7280'
const line = '#e7e5e4'

function tableContent(t: ReportTable, first: boolean): Content[] {
  const header = t.columns.map((c) => ({ text: c.header, bold: true, color: muted, fontSize: 8.5, alignment: c.kind === 'money' ? 'right' : 'left' }))
  const body = t.rows.map((r) => r.cells.map((cell, i) => {
    const kind = t.columns[i]?.kind
    const strong = r.style === 'heading' || r.style === 'total' || r.style === 'subtotal'
    return { text: display(cell, kind), bold: strong, alignment: kind === 'money' ? 'right' : 'left', fontSize: 9 }
  }))
  const widths = t.columns.map((c) => (c.kind === 'money' ? 75 : c.kind === 'date' ? 60 : '*'))
  return ([
    { text: t.title, fontSize: 15, bold: true, color: ink, ...(first ? {} : { pageBreak: 'before' as const }) },
    ...(t.subtitle ? [{ text: t.subtitle, color: muted, fontSize: 9.5, margin: [0, 2, 0, 0] as [number, number, number, number] }] : []),
    {
      margin: [0, 12, 0, 0],
      table: { headerRows: 1, widths, body: [header, ...body] },
      layout: {
        hLineWidth: (i: number) => (i === 1 ? 0.8 : 0.4),
        vLineWidth: () => 0,
        hLineColor: () => line,
        paddingTop: () => 4, paddingBottom: () => 4,
        fillColor: (i: number) => (i > 0 && t.rows[i - 1]?.style === 'total' ? '#f5f5f4' : null),
      },
    },
    ...(t.note ? [{ text: t.note, color: muted, fontSize: 8.5, margin: [0, 10, 0, 0] as [number, number, number, number] }] : []),
  ] as unknown as Content[])
}

/** Renders one or more tables into a PDF (each table starts on a new page). */
export async function toPdf(tables: ReportTable[], footer: string): Promise<Uint8Array> {
  const pdfMake = (await import('pdfmake/build/pdfmake')).default as unknown as {
    addFontContainer: (c: unknown) => void
    createPdf: (d: TDocumentDefinitions) => { getBuffer: () => Promise<Uint8Array> }
  }
  const helvetica = (await import('pdfmake/build/standard-fonts/Helvetica')).default
  pdfMake.addFontContainer(helvetica)
  const doc: TDocumentDefinitions = {
    pageSize: 'LETTER',
    pageMargins: [48, 48, 48, 56],
    defaultStyle: { font: 'Helvetica', color: ink },
    info: { title: tables[0]?.title ?? 'Report' },
    footer: (page, pages) => ({
      columns: [{ text: footer, color: muted, fontSize: 8 }, { text: `Page ${page} of ${pages}`, alignment: 'right', color: muted, fontSize: 8 }],
      margin: [48, 16, 48, 0],
    }),
    content: tables.flatMap((t, i) => tableContent(t, i === 0)),
  }
  return pdfMake.createPdf(doc).getBuffer()
}
