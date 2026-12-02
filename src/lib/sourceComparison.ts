export interface SourceComparisonChange { column: string; before?: string; after?: string }
export interface SourceComparisonDifference {
  sourceRow?: number; pastedRow?: number; customerName?: string; phoneLast4?: string
  type: 'changed' | 'added' | 'removed'; changes: SourceComparisonChange[]
}
export interface SourceComparisonSummary { matchedRows: number; changedRows: number; addedRows: number; removedRows: number; totalRows: number }
export interface SourceComparison {
  status: 'matched' | 'different' | 'unavailable' | 'invalid'
  referenceFile?: string; referencePeriod?: string; summary: SourceComparisonSummary
  differences: SourceComparisonDifference[]; message?: string
}
