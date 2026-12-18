import React, { useMemo, useState } from 'react'
import { NumInput } from './NumInput'
import { getLayout, type QuestionType } from '../lib/layout'
import {
  getExamSpec,
  gradeAnswers,
  type ClassRoster,
  type Exam,
  type ScanRecord,
  type ScanStatus,
} from '../lib/storage'

interface ReviewModalProps {
  exam: Exam
  roster?: ClassRoster
  initialRecord: ScanRecord
  title?: string
  onSave: (updated: ScanRecord) => void
  onCancel: () => void
}

function typeLabel(t: QuestionType): string {
  if (t === 'judge') return '判断'
  if (t === 'match') return '连线'
  return '选择'
}

export const ReviewModal: React.FC<ReviewModalProps> = ({
  exam,
  roster,
  initialRecord,
  title = '异常复核与确认',
  onSave,
  onCancel,
}) => {
  const layout = useMemo(() => getLayout(getExamSpec(exam)), [exam])
  const hasMultiType =
    layout.sections.length > 1 || (layout.sections[0] && layout.sections[0].type !== 'choice')

  const [seat, setSeat] = useState<number>(initialRecord.seat || 1)
  const [answers, setAnswers] = useState<string[]>(() =>
    Array.from({ length: layout.numQ }, (_, i) => initialRecord.answers[i] ?? ''),
  )
  const [statuses, setStatuses] = useState<ScanStatus[]>(() =>
    Array.from({ length: layout.numQ }, (_, i) => initialRecord.statuses[i] ?? 'ok'),
  )

  const flaggedIndices = useMemo(
    () => statuses.map((s, i) => (s !== 'ok' ? i : -1)).filter((i) => i >= 0),
    [statuses],
  )

  const { score, correctCount } = useMemo(
    () => gradeAnswers(answers, exam),
    [answers, exam],
  )

  const studentName = roster?.students[seat]

  function setAnswerAt(idx: number, val: string) {
    setAnswers((prev) => {
      const next = [...prev]
      next[idx] = val
      return next
    })
    setStatuses((prev) => {
      const next = [...prev]
      next[idx] = 'ok'
      return next
    })
  }

  function handleConfirm() {
    const cleanSeat = Math.max(1, Math.min(60, Math.round(seat || 1)))
    onSave({
      ...initialRecord,
      seat: cleanSeat,
      answers,
      statuses,
      score,
      correctCount,
      needsReview: false,
    })
  }

  return (
    <div className="modal-backdrop no-print" style={{ zIndex: 120 }}>
      <div className="modal-sheet">
        <div className="modal-head">
          <span>{title}</span>
          <span className="badge badge-info">
            得分：{score}（对 {correctCount}/{layout.numQ}）
          </span>
        </div>

        <div className="modal-body">
          {initialRecord.thumbnail && (
            <div style={{ textAlign: 'center' }}>
              <img
                src={initialRecord.thumbnail}
                alt="答题卡缩略图"
                style={{
                  maxWidth: '100%',
                  maxHeight: 200,
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  objectFit: 'contain',
                }}
              />
            </div>
          )}

          <div className="card" style={{ padding: 10, background: 'var(--surface-alt)' }}>
            <div className="row-between">
              <div className="field" style={{ flex: 1 }}>
                <span className="field-label">
                  学生座号（01–60）{studentName ? `· ${studentName}` : ''}
                </span>
                <NumInput
                  value={seat}
                  min={1}
                  max={60}
                  fallback={1}
                  onChange={setSeat}
                />
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', paddingTop: 18 }}>
                {seat < 1 || seat > 60 ? '⚠ 请核对座号' : studentName ? `姓名：${studentName}` : '未关联姓名'}
              </div>
            </div>
          </div>

          {flaggedIndices.length > 0 && (
            <div>
              <div className="field-label" style={{ color: '#b45309', marginBottom: 6 }}>
                ⚠ 待人工确认题目（{flaggedIndices.length} 题）：
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {flaggedIndices.map((idx) => {
                  const q = layout.questions[idx]
                  if (!q) return null
                  const st = statuses[idx]
                  const label = st === 'blank' ? '未涂/漏涂' : st === 'multi' ? '疑似多涂' : '较浅/模糊'
                  const keyOpt = exam.answerKey[idx]
                  return (
                    <div key={idx} className="row-between card" style={{ padding: '8px 10px' }}>
                      <div>
                        <strong>
                          第 {q.num} 题{hasMultiType ? `[${typeLabel(q.type)}]` : ''}
                        </strong>{' '}
                        <span className="badge badge-warn">{label}</span>
                        {keyOpt && <span className="muted" style={{ marginLeft: 6 }}>标答:{keyOpt}</span>}
                      </div>
                      <div className="pill-group" style={{ flexWrap: 'wrap' }}>
                        {q.options.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            className={`pill ${answers[idx] === opt ? 'selected' : ''}`}
                            onClick={() => setAnswerAt(idx, opt)}
                          >
                            {opt}
                          </button>
                        ))}
                        <button
                          type="button"
                          className={`pill ${answers[idx] === '' ? 'selected' : ''}`}
                          onClick={() => setAnswerAt(idx, '')}
                        >
                          空
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          <div>
            <div className="field-label" style={{ marginBottom: 6 }}>
              全部作答明细（点击可修改）：
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {layout.questions.map((q) => {
                const idx = q.index
                const ans = answers[idx] ?? ''
                const keyOpt = exam.answerKey[idx]
                const isWrong = Boolean(keyOpt && ans !== keyOpt)
                const isRight = Boolean(keyOpt && ans === keyOpt)
                return (
                  <div
                    key={idx}
                    className="row-between"
                    style={{
                      padding: '4px 6px',
                      borderRadius: 8,
                      background: statuses[idx] !== 'ok' ? 'var(--warn-soft)' : 'transparent',
                    }}
                  >
                    <div style={{ fontSize: 13 }}>
                      <strong>#{q.num}</strong>
                      {hasMultiType && (
                        <span className="muted" style={{ marginLeft: 4 }}>
                          [{typeLabel(q.type)}]
                        </span>
                      )}{' '}
                      {keyOpt && <span className="muted">(标答 {keyOpt})</span>}
                    </div>
                    <div className="pill-group" style={{ flexWrap: 'wrap' }}>
                      {q.options.map((opt) => {
                        let cls = 'pill'
                        if (ans === opt) {
                          cls += isRight ? ' correct' : isWrong ? ' wrong' : ' selected'
                        }
                        return (
                          <button
                            key={opt}
                            type="button"
                            className={cls}
                            onClick={() => setAnswerAt(idx, opt)}
                          >
                            {opt}
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        className={`pill ${ans === '' ? 'selected' : ''}`}
                        onClick={() => setAnswerAt(idx, '')}
                      >
                        空
                      </button>
                      <span
                        style={{
                          minWidth: 20,
                          textAlign: 'center',
                          fontWeight: 800,
                          fontSize: 15,
                          lineHeight: '32px',
                          color: !keyOpt
                            ? 'var(--text-muted)'
                            : isRight
                              ? '#047857'
                              : '#b91c1c',
                        }}
                      >
                        {!keyOpt ? '-' : isRight ? '✓' : '✕'}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" style={{ flex: 1 }} onClick={onCancel}>
            放弃
          </button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} onClick={handleConfirm}>
            确认保存成绩
          </button>
        </div>
      </div>
    </div>
  )
}
