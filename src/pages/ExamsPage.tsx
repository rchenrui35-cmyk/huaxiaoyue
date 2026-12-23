import React, { useRef, useState } from 'react'
import { CameraScanner, type ScannerCapturePayload } from '../components/CameraScanner'
import { NumInput } from '../components/NumInput'
import { imageFileToRgba } from '../lib/imageUtils'
import {
  CHOICE_OPTIONS,
  JUDGE_OPTIONS,
  MATCH_OPTIONS,
  MAX_CHOICE,
  MAX_JUDGE,
  MAX_MATCH,
  getTotalQuestions,
  normalizeSpec,
  type CardSpec,
} from '../lib/layout'
import { recognizeCard } from '../lib/omr'
import { playSuccessBeep, playWarningBeep, unlockAudio } from '../lib/sound'
import {
  formatSpecSummary,
  getExamFullScore,
  getExamPoints,
  getExamSpec,
  parseAnswerStringForSpec,
  uid,
  type ClassRoster,
  type Exam,
} from '../lib/storage'

interface ExamsPageProps {
  exams: Exam[]
  activeExamId: string | null
  rosters: ClassRoster[]
  onSelectExam: (id: string) => void
  onSaveExam: (exam: Exam) => Promise<void>
  onDeleteExam: (id: string) => Promise<void>
  onGoScan: () => void
}

interface EditorState {
  id: string
  title: string
  rosterId?: string
  createdAt: number
  choiceEnabled: boolean
  choiceCount: number
  choicePoints: number
  judgeEnabled: boolean
  judgeCount: number
  judgePoints: number
  matchEnabled: boolean
  matchCount: number
  matchPoints: number
  choiceKey: string[]
  judgeKey: string[]
  matchKey: string[]
}

function resizeArr(arr: string[], len: number): string[] {
  return Array.from({ length: len }, (_, i) => arr[i] ?? '')
}

function examToEditor(exam: Exam): EditorState {
  const spec = getExamSpec(exam)
  const pts = getExamPoints(exam)
  const cEnd = spec.choiceCount
  const jEnd = cEnd + spec.judgeCount
  const mEnd = jEnd + spec.matchCount
  return {
    id: exam.id,
    title: exam.title,
    rosterId: exam.rosterId,
    createdAt: exam.createdAt,
    choiceEnabled: spec.choiceCount > 0,
    choiceCount: spec.choiceCount > 0 ? spec.choiceCount : 10,
    choicePoints: pts.choice,
    judgeEnabled: spec.judgeCount > 0,
    judgeCount: spec.judgeCount > 0 ? spec.judgeCount : 5,
    judgePoints: pts.judge,
    matchEnabled: spec.matchCount > 0,
    matchCount: spec.matchCount > 0 ? spec.matchCount : 5,
    matchPoints: pts.match,
    choiceKey: resizeArr(exam.answerKey.slice(0, cEnd), spec.choiceCount > 0 ? spec.choiceCount : 10),
    judgeKey: resizeArr(exam.answerKey.slice(cEnd, jEnd), spec.judgeCount > 0 ? spec.judgeCount : 5),
    matchKey: resizeArr(exam.answerKey.slice(jEnd, mEnd), spec.matchCount > 0 ? spec.matchCount : 5),
  }
}

function editorToSpec(ed: EditorState): CardSpec {
  return normalizeSpec({
    choiceCount: ed.choiceEnabled ? ed.choiceCount : 0,
    judgeCount: ed.judgeEnabled ? ed.judgeCount : 0,
    matchCount: ed.matchEnabled ? ed.matchCount : 0,
  })
}

export const ExamsPage: React.FC<ExamsPageProps> = ({
  exams,
  activeExamId,
  rosters,
  onSelectExam,
  onSaveExam,
  onDeleteExam,
  onGoScan,
}) => {
  const [editing, setEditing] = useState<EditorState | null>(null)
  const [bulkText, setBulkText] = useState('')
  const [scanningKey, setScanningKey] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const keyFileInputRef = useRef<HTMLInputElement | null>(null)

  function startNewExam() {
    setEditing({
      id: uid('exam'),
      title: `随堂测验 ${exams.length + 1}`,
      rosterId: rosters[0]?.id,
      createdAt: Date.now(),
      choiceEnabled: true,
      choiceCount: 20,
      choicePoints: 5,
      judgeEnabled: false,
      judgeCount: 5,
      judgePoints: 2,
      matchEnabled: false,
      matchCount: 5,
      matchPoints: 2,
      choiceKey: Array(20).fill(''),
      judgeKey: Array(5).fill(''),
      matchKey: Array(5).fill(''),
    })
    setBulkText('')
    setNotice(null)
  }

  function startEditExam(exam: Exam) {
    const ed = examToEditor(exam)
    setEditing(ed)
    setBulkText(exam.answerKey.map((a) => a || '_').join(''))
    setNotice(null)
  }

  function toggleSection(kind: 'choice' | 'judge' | 'match', checked: boolean) {
    if (!editing) return
    const next = { ...editing }
    if (kind === 'choice') next.choiceEnabled = checked
    if (kind === 'judge') next.judgeEnabled = checked
    if (kind === 'match') next.matchEnabled = checked
    if (!next.choiceEnabled && !next.judgeEnabled && !next.matchEnabled) {
      setNotice('至少需要保留一种题型')
      return
    }
    setNotice(null)
    setEditing(next)
  }

  function applyBulkLetters() {
    if (!editing) return
    const spec = editorToSpec(editing)
    const parsed = parseAnswerStringForSpec(bulkText, spec)
    setEditing({
      ...editing,
      choiceKey: spec.choiceCount > 0 ? parsed.choiceKey : editing.choiceKey,
      judgeKey: spec.judgeCount > 0 ? parsed.judgeKey : editing.judgeKey,
      matchKey: spec.matchCount > 0 ? parsed.matchKey : editing.matchKey,
    })
    const count =
      parsed.choiceKey.filter(Boolean).length +
      parsed.judgeKey.filter(Boolean).length +
      parsed.matchKey.filter(Boolean).length
    setNotice(`已导入 ${count}/${getTotalQuestions(spec)} 题标准答案`)
  }

  function handleKeyCaptured(payload: ScannerCapturePayload) {
    if (!editing) return
    const res = payload.result
    if (!res.ok || !res.questions) {
      playWarningBeep()
      return
    }
    const spec = res.spec ?? normalizeSpec(res.numQ)
    const cEnd = spec.choiceCount
    const jEnd = cEnd + spec.judgeCount
    const mEnd = jEnd + spec.matchCount
    const ans = res.questions.map((q) => q.answer ?? '')

    setEditing({
      ...editing,
      choiceEnabled: spec.choiceCount > 0,
      choiceCount: spec.choiceCount > 0 ? spec.choiceCount : editing.choiceCount,
      judgeEnabled: spec.judgeCount > 0,
      judgeCount: spec.judgeCount > 0 ? spec.judgeCount : editing.judgeCount,
      matchEnabled: spec.matchCount > 0,
      matchCount: spec.matchCount > 0 ? spec.matchCount : editing.matchCount,
      choiceKey: spec.choiceCount > 0 ? ans.slice(0, cEnd) : editing.choiceKey,
      judgeKey: spec.judgeCount > 0 ? ans.slice(cEnd, jEnd) : editing.judgeKey,
      matchKey: spec.matchCount > 0 ? ans.slice(jEnd, mEnd) : editing.matchKey,
    })
    setBulkText(ans.map((a) => a || '_').join(''))
    setScanningKey(false)
    playSuccessBeep()
    setNotice(`已从教师标准卡识别 ${res.numQ} 题答案（已自动匹配题型与题量）`)
  }

  async function handleKeyPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !editing) return
    try {
      const { rgba } = await imageFileToRgba(file)
      const res = recognizeCard(rgba, editorToSpec(editing))
      if (!res.ok || !res.questions) {
        playWarningBeep()
        setNotice(res.reason || '未能识别标准答案卡')
        return
      }
      handleKeyCaptured({ result: res, thumbnail: '' })
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '读取图片失败')
    }
  }

  async function handleSave() {
    if (!editing) return
    const spec = editorToSpec(editing)
    const totalQ = getTotalQuestions(spec)
    const cPts = Math.max(0.5, Number(editing.choicePoints) || 1)
    const jPts = Math.max(0.5, Number(editing.judgePoints) || 1)
    const mPts = Math.max(0.5, Number(editing.matchPoints) || 1)

    const answerKey = [
      ...(spec.choiceCount > 0 ? resizeArr(editing.choiceKey, spec.choiceCount) : []),
      ...(spec.judgeCount > 0 ? resizeArr(editing.judgeKey, spec.judgeCount) : []),
      ...(spec.matchCount > 0 ? resizeArr(editing.matchKey, spec.matchCount) : []),
    ]

    const clean: Exam = {
      id: editing.id,
      title: editing.title.trim() || '未命名测验',
      numQ: totalQ,
      pointsPerQ: cPts,
      choiceCount: spec.choiceCount,
      judgeCount: spec.judgeCount,
      matchCount: spec.matchCount,
      choicePoints: cPts,
      judgePoints: jPts,
      matchPoints: mPts,
      answerKey,
      rosterId: editing.rosterId,
      createdAt: editing.createdAt,
      updatedAt: Date.now(),
    }
    await onSaveExam(clean)
    onSelectExam(clean.id)
    setEditing(null)
  }

  if (editing) {
    const spec = editorToSpec(editing)
    const totalQ = getTotalQuestions(spec)
    const fullScore =
      Math.round(
        (spec.choiceCount * editing.choicePoints +
          spec.judgeCount * editing.judgePoints +
          spec.matchCount * editing.matchPoints) *
          100,
      ) / 100
    const filledCount =
      (spec.choiceCount > 0 ? resizeArr(editing.choiceKey, spec.choiceCount).filter(Boolean).length : 0) +
      (spec.judgeCount > 0 ? resizeArr(editing.judgeKey, spec.judgeCount).filter(Boolean).length : 0) +
      (spec.matchCount > 0 ? resizeArr(editing.matchKey, spec.matchCount).filter(Boolean).length : 0)

    const choiceActive = editing.choiceEnabled ? editing.choiceCount : 0
    const judgeActive = editing.judgeEnabled ? editing.judgeCount : 0

    return (
      <div className="page-content">
        <div className="card">
          <div className="card-title">
            <span>{exams.some((e) => e.id === editing.id) ? '编辑考试' : '新建考试'}</span>
            <button className="btn btn-sm" onClick={() => setEditing(null)}>
              取消
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <span className="field-label">考试名称</span>
              <input
                className="input"
                value={editing.title}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                placeholder="例如：八上生物第三章小测"
              />
            </div>

            {/* 题型、题量与分值配置 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="row-between">
                <span className="field-label">题型与分值设置（勾选启用）</span>
                <span className="badge badge-info">
                  共 {totalQ} 题 · 满分 {fullScore} 分
                </span>
              </div>

              {/* 选择题 */}
              <div
                className="card"
                style={{ padding: '10px 12px', background: 'var(--surface-alt)' }}
              >
                <label className="row" style={{ fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editing.choiceEnabled}
                    onChange={(e) => toggleSection('choice', e.target.checked)}
                  />
                  <span>选择题（4 选项：A / B / C / D）</span>
                </label>
                {editing.choiceEnabled && (
                  <div className="row" style={{ marginTop: 8 }}>
                    <div className="field" style={{ flex: 1 }}>
                      <span className="field-label">题量（1–{MAX_CHOICE}）</span>
                      <NumInput
                        value={editing.choiceCount}
                        min={1}
                        max={MAX_CHOICE}
                        fallback={10}
                        onChange={(n) =>
                          setEditing((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  choiceCount: n,
                                  choiceKey: resizeArr(prev.choiceKey, n),
                                }
                              : null,
                          )
                        }
                      />
                    </div>
                    <div className="field" style={{ flex: 1 }}>
                      <span className="field-label">每题分值</span>
                      <NumInput
                        value={editing.choicePoints}
                        min={0.5}
                        max={100}
                        fallback={5}
                        allowDecimal
                        onChange={(n) =>
                          setEditing((prev) => (prev ? { ...prev, choicePoints: n } : null))
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 判断题 */}
              <div
                className="card"
                style={{ padding: '10px 12px', background: 'var(--surface-alt)' }}
              >
                <label className="row" style={{ fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editing.judgeEnabled}
                    onChange={(e) => toggleSection('judge', e.target.checked)}
                  />
                  <span>判断题（2 选项：A / B）</span>
                </label>
                {editing.judgeEnabled && (
                  <div className="row" style={{ marginTop: 8 }}>
                    <div className="field" style={{ flex: 1 }}>
                      <span className="field-label">题量（1–{MAX_JUDGE}）</span>
                      <NumInput
                        value={editing.judgeCount}
                        min={1}
                        max={MAX_JUDGE}
                        fallback={5}
                        onChange={(n) =>
                          setEditing((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  judgeCount: n,
                                  judgeKey: resizeArr(prev.judgeKey, n),
                                }
                              : null,
                          )
                        }
                      />
                    </div>
                    <div className="field" style={{ flex: 1 }}>
                      <span className="field-label">每题分值</span>
                      <NumInput
                        value={editing.judgePoints}
                        min={0.5}
                        max={100}
                        fallback={2}
                        allowDecimal
                        onChange={(n) =>
                          setEditing((prev) => (prev ? { ...prev, judgePoints: n } : null))
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 连线题 */}
              <div
                className="card"
                style={{ padding: '10px 12px', background: 'var(--surface-alt)' }}
              >
                <label className="row" style={{ fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editing.matchEnabled}
                    onChange={(e) => toggleSection('match', e.target.checked)}
                  />
                  <span>连线题（5 选项：A / B / C / D / E）</span>
                </label>
                {editing.matchEnabled && (
                  <div className="row" style={{ marginTop: 8 }}>
                    <div className="field" style={{ flex: 1 }}>
                      <span className="field-label">题量（1–{MAX_MATCH}）</span>
                      <NumInput
                        value={editing.matchCount}
                        min={1}
                        max={MAX_MATCH}
                        fallback={5}
                        onChange={(n) =>
                          setEditing((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  matchCount: n,
                                  matchKey: resizeArr(prev.matchKey, n),
                                }
                              : null,
                          )
                        }
                      />
                    </div>
                    <div className="field" style={{ flex: 1 }}>
                      <span className="field-label">每题分值</span>
                      <NumInput
                        value={editing.matchPoints}
                        min={0.5}
                        max={100}
                        fallback={2}
                        allowDecimal
                        onChange={(n) =>
                          setEditing((prev) => (prev ? { ...prev, matchPoints: n } : null))
                        }
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="field">
              <span className="field-label">默认班级名单（可选；同一场考试阅卷时可随时切换不同班级）</span>
              <select
                className="select"
                value={editing.rosterId ?? ''}
                onChange={(e) =>
                  setEditing({ ...editing, rosterId: e.target.value || undefined })
                }
              >
                <option value="">不预设（阅卷页按需选班）</option>
                {rosters.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}（{Object.keys(r.students).length}人）
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* 标准答案设置 */}
        <div className="card">
          <div className="card-title">
            <span>标准答案（已设 {filledCount}/{totalQ} 题）</span>
            <span className="muted">满分 {fullScore} 分</span>
          </div>

          <div className="row" style={{ marginBottom: 10 }}>
            <button
              type="button"
              className="btn btn-soft"
              style={{ flex: 1 }}
              onClick={() => {
                unlockAudio()
                setScanningKey(true)
              }}
            >
              📷 扫教师标准答案卡
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => keyFileInputRef.current?.click()}
            >
              🖼 选图识别
            </button>
          </div>
          <input
            ref={keyFileInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={handleKeyPhoto}
          />

          <div className="row" style={{ marginBottom: 10 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="快速粘贴字母串（支持 A–E），如：ABCDABABCDE"
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
            />
            <button type="button" className="btn" onClick={applyBulkLetters}>
              批量填入
            </button>
          </div>

          {notice && (
            <div
              style={{
                marginBottom: 10,
                padding: '8px 10px',
                borderRadius: 10,
                background: 'var(--primary-soft)',
                color: 'var(--primary-dark)',
                fontSize: 13,
              }}
            >
              {notice}
            </div>
          )}

          {spec.choiceCount > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div className="field-label" style={{ marginBottom: 6 }}>
                选择题（A–D · 每题 {editing.choicePoints} 分）
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {resizeArr(editing.choiceKey, spec.choiceCount).map((ans, idx) => (
                  <div key={idx} className="row-between" style={{ padding: '4px 0' }}>
                    <strong style={{ fontSize: 13, minWidth: 46 }}>第 {idx + 1} 题</strong>
                    <div className="pill-group">
                      {CHOICE_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`pill ${ans === opt ? 'selected' : ''}`}
                          onClick={() => {
                            const next = resizeArr(editing.choiceKey, spec.choiceCount)
                            next[idx] = next[idx] === opt ? '' : opt
                            setEditing({ ...editing, choiceKey: next })
                          }}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {spec.judgeCount > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div className="field-label" style={{ marginBottom: 6 }}>
                判断题（A / B · 每题 {editing.judgePoints} 分）
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {resizeArr(editing.judgeKey, spec.judgeCount).map((ans, idx) => (
                  <div key={idx} className="row-between" style={{ padding: '4px 0' }}>
                    <strong style={{ fontSize: 13, minWidth: 46 }}>
                      第 {choiceActive + idx + 1} 题
                    </strong>
                    <div className="pill-group">
                      {JUDGE_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`pill ${ans === opt ? 'selected' : ''}`}
                          onClick={() => {
                            const next = resizeArr(editing.judgeKey, spec.judgeCount)
                            next[idx] = next[idx] === opt ? '' : opt
                            setEditing({ ...editing, judgeKey: next })
                          }}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {spec.matchCount > 0 && (
            <div>
              <div className="field-label" style={{ marginBottom: 6 }}>
                连线题（A–E · 每题 {editing.matchPoints} 分）
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {resizeArr(editing.matchKey, spec.matchCount).map((ans, idx) => (
                  <div key={idx} className="row-between" style={{ padding: '4px 0' }}>
                    <strong style={{ fontSize: 13, minWidth: 46 }}>
                      第 {choiceActive + judgeActive + idx + 1} 题
                    </strong>
                    <div className="pill-group">
                      {MATCH_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`pill ${ans === opt ? 'selected' : ''}`}
                          onClick={() => {
                            const next = resizeArr(editing.matchKey, spec.matchCount)
                            next[idx] = next[idx] === opt ? '' : opt
                            setEditing({ ...editing, matchKey: next })
                          }}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="row">
          <button type="button" className="btn" style={{ flex: 1 }} onClick={() => setEditing(null)}>
            返回
          </button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} onClick={handleSave}>
            保存考试
          </button>
        </div>

        {scanningKey && (
          <CameraScanner
            mode="key"
            expectedSpec={spec}
            bannerText="请对准涂好标准答案的教师卡"
            onCapture={handleKeyCaptured}
            onFallbackUpload={() => keyFileInputRef.current?.click()}
            onClose={() => setScanningKey(false)}
          />
        )}
      </div>
    )
  }

  return (
    <div className="page-content">
      <div className="row-between">
        <strong style={{ fontSize: 16 }}>考试列表（{exams.length}）</strong>
        <button className="btn btn-primary" onClick={startNewExam}>
          ＋ 新建考试
        </button>
      </div>

      {exams.length === 0 ? (
        <div className="card muted" style={{ textAlign: 'center', padding: 24 }}>
          还没有考试，点击右上角「新建考试」即可开始。
        </div>
      ) : (
        exams.map((ex) => {
          const isCurrent = ex.id === activeExamId
          const roster = rosters.find((r) => r.id === ex.rosterId)
          const keyCnt = ex.answerKey.filter(Boolean).length
          const full = getExamFullScore(ex)
          return (
            <div
              key={ex.id}
              className="card"
              style={{
                borderColor: isCurrent ? 'var(--primary)' : undefined,
                borderWidth: isCurrent ? 2 : 1,
              }}
            >
              <div className="row-between" style={{ marginBottom: 6 }}>
                <strong style={{ fontSize: 15 }}>{ex.title}</strong>
                {isCurrent && <span className="badge badge-info">当前使用</span>}
              </div>
              <div className="muted" style={{ marginBottom: 10 }}>
                {formatSpecSummary(ex)}（满分 {full} 分）· 答案 {keyCnt}/{ex.numQ}
                {roster ? ` · ${roster.name}` : ''}
              </div>
              <div className="row">
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    onSelectExam(ex.id)
                    onGoScan()
                  }}
                >
                  去阅卷
                </button>
                <button className="btn btn-sm" onClick={() => startEditExam(ex)}>
                  编辑 / 答案
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    if (window.confirm(`确认删除考试「${ex.title}」及其所有阅卷成绩吗？`)) {
                      void onDeleteExam(ex.id)
                    }
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}
