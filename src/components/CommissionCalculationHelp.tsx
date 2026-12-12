import type { Lead } from '../types'
import { EXPECTED_COMMISSION_PERCENT, expectedRebateBreakdownFor, isSubscriptionRebatePartner, lumpSumAmountFor, manualCommissionBasisUsedFor, purchaseOrderStagesFor, isFinancialOwnerFor, subscriptionAmountFor } from '../lib/salesFinance'
import './CommissionCalculationHelp.css'

const formatWon = (value: number) => `${value.toLocaleString('ko-KR')}원`

export function CommissionCalculationHelp({ lead }: { lead: Lead }) {
  const breakdown = expectedRebateBreakdownFor(lead)
  const methods = [
    { kind: 'lumpSum' as const, label: '일시불', entered: lumpSumAmountFor(lead), basis: breakdown.lumpSumBasis, fee: breakdown.lumpSumCommission,
      rate: EXPECTED_COMMISSION_PERCENT.lumpSum, applicable: true, manual: manualCommissionBasisUsedFor(lead, 'lumpSum') },
    { kind: 'subscription' as const, label: '구독', entered: subscriptionAmountFor(lead), basis: breakdown.subscriptionBasis, fee: breakdown.subscriptionCommission,
      rate: EXPECTED_COMMISSION_PERCENT.subscription, applicable: isSubscriptionRebatePartner(lead.partnerName),
      manual: manualCommissionBasisUsedFor(lead, 'subscription') },
  ].filter(method => method.entered > 0 || method.basis !== 0)
  if (!methods.length) return null
  const exclusion = (kind: 'lumpSum' | 'subscription', entered: number, applicable: boolean) => {
    if (!applicable) return '0원 · 수수료 대상 업체 아님'
    if (!isFinancialOwnerFor(lead, kind)) return '0원 · 기준 고객에서 계산'
    const stages = purchaseOrderStagesFor(lead, kind)
    if (stages.length === 1 && stages[0] === '취소') return '0원 · 취소 주문 제외'
    if (!stages.includes('확정')) {
      const stage = stages.includes('예약') ? '예약' : stages.includes('가예약') ? '가예약' : stages.includes('출하대기') ? '출하대기' : undefined
      if (stage) return stage+' '+formatWon(entered)+' · 확정 전 미반영'
    }
    return '0원 · 정산 기준액 미반영'
  }

  return <details className="commission-calculation-help" onClick={event => event.stopPropagation()}>
    <summary>수수료 계산</summary>
    <dl>{methods.map(({ kind, label, entered, basis, fee, rate, applicable, manual }) => <div key={label}>
      <dt>{label}</dt>
      <dd>{basis !== 0 ? <>{formatWon(basis)} × {rate}% = <b>{formatWon(fee)}</b>{manual ? ' · 수기 입력 기준' : ''}</>
        : <>{exclusion(kind, entered, applicable)}</>}</dd>
    </div>)}</dl>
  </details>
}

