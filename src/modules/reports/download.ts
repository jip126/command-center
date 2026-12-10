import { toCsv, fileSafe, type ReportTable } from '../../lib/table'
import { toXlsx } from '../../lib/xlsx'

export function saveBytes(bytes: Uint8Array | string, fileName: string, type: string) {
  const blob = new Blob([bytes as BlobPart], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export async function exportTable(t: ReportTable, format: 'csv' | 'xlsx' | 'pdf', baseName: string) {
  const name = fileSafe(baseName)
  if (format === 'csv') return saveBytes('﻿' + toCsv(t), `${name}.csv`, 'text/csv;charset=utf-8')
  if (format === 'xlsx') return saveBytes(toXlsx([{ sheet: t.title, table: t }]), `${name}.xlsx`,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  const { toPdf } = await import('../../lib/pdf')
  saveBytes(await toPdf([t], `${t.subtitle ?? ''} · generated ${new Date().toLocaleDateString('en-CA')}`), `${name}.pdf`, 'application/pdf')
}
