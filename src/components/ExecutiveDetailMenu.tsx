import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import './ExecutiveDetailMenu.css'

interface DetailItem { id: string; label: string; count?: string; content: ReactNode }

export function ExecutiveDetailMenu({ items }: { items: DetailItem[] }) {
  const scope = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const close = (index: number) => { setSelected(null); buttons.current[index]?.focus() }
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const target = event.key === 'ArrowRight' ? (index + 1) % items.length
      : event.key === 'ArrowLeft' ? (index + items.length - 1) % items.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null
    if (target !== null) { event.preventDefault(); buttons.current[target]?.focus() }
  }
  return <div className="exec-detail-menu">
    <div className="exec-detail-choices" role="group" aria-label="상세 현황 선택" style={{ gridTemplateColumns: 'repeat('+Math.max(1, items.length)+', minmax(0, 1fr))' }}>
      {items.map((item, index) => <button type="button" key={item.id} id={scope + '-choice-' + item.id} className="exec-detail-choice" ref={node => { buttons.current[index] = node }} aria-expanded={selected === item.id} aria-controls={scope + '-panel-' + item.id} onKeyDown={event => move(event, index)} onClick={() => setSelected(value => value === item.id ? null : item.id)}><strong>{item.label}</strong>{item.count ? <span>{item.count}</span> : null}</button>)}
    </div>
    {items.map((item, index) => <section key={item.id} className="exec-detail-content" id={scope + '-panel-' + item.id} role="region" aria-labelledby={scope + '-choice-' + item.id} hidden={selected !== item.id}>
      <header className="exec-detail-content-heading"><h4>{item.label}</h4><button type="button" aria-label={item.label + ' 닫기'} onClick={() => close(index)}><X size={13} aria-hidden="true"/>닫기</button></header>
      {item.content}
    </section>)}
  </div>
}
