import type { RawPasteIssue, RawPastePlan, RawPasteRow } from './rawPasteImport'

export interface DataPasteInput {
  kind: 'lumpSum' | 'subscription' | 'appointments'
  period: string
  text: string
  completeMonth?: boolean
  scope?: 'detected-month'
}

export interface DataPasteRow extends RawPasteRow {
  registeredAt?: string
  visitScheduledDate?: string
  appointmentType?: string
  appointmentStatus?: string
  action?: 'create' | 'update'
}

export interface DataPastePreviewPlan {
  rows: DataPasteRow[]
  issues: RawPasteIssue[]
  summary: RawPastePlan['summary'] & { newCount?: number; excluded?: number; detectedPeriod?: string }
}
