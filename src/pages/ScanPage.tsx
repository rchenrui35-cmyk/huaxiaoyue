import React, { useEffect, useMemo, useRef, useState } from 'react'
import { CameraScanner, type ScannerCapturePayload } from '../components/CameraScanner'
import { ReviewModal } from '../components/ReviewModal'
import { generateMockFilledCard } from '../lib/cardSvg'
import { imageFileToRgba, renderMockCardCanvas } from '../lib/imageUtils'
import { specEquals } from '../lib/layout'
import { recognizeCard, warpCardToCanvas, type OmrResult } from '../lib/omr'
import {
  playSuccessBeep,
  playWarningBeep,
  speakScore,
  stopSpeech,
  unlockAudio,
  unlockSpeech,
} from '../lib/sound'
import {
  formatSpecSummary,
  getExamFullScore,
  getExamSpec,
  getRosterDisplayName,
  gradeAnswers,
  resolveRecordClassId,
  uid,
  type ClassRoster,
  type Exam,
  type ScanRecord,
  type ScanStatus,
} from '../lib/storage'

interface ScanPageProps {
  exams: Exam[]
  activeExam: Exam | null
  records: ScanRecord[]
  rosters: ClassRoster[]
  onSelectExam: (id: string) => void
  onCreateDemoExam: () => void
  onGoExams: () => void
  onSaveRecord: (rec: ScanRecord) => Promise<void>
  onDeleteRecord: (id: string) => Promise<void>
}

const VOICE_KEY = 'quick-omr-voice'
const CLASS_KEY_PREFIX = 'quick-omr-class-'

export const ScanPage: React.FC<ScanPageProps> = ({
  exams,
  activeExam,
  records,
  rosters,
  onSelectExam,
  onCreateDemoExam,
  onGoExams,
  onSaveRecord,
  onDeleteRecord,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const autoResumeCancelRef = useRef<(() => void) | null>(null)
  const [scanning, setScanning] = useState(false)
  const [lastToast, setLastToast] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [resultPopup, setResultPopup] = useState<ScanRecord | null>(null)
  const [resetLockTrigger, setResetLockTrigger] = useState(0)
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(VOICE_KEY) !== '0'
    } catch {
      return true
    }
  })
  const [reviewing, setReviewing] = useState<{ record: ScanRecord; title: string } | null>(null)
  const [selectedClassId, setSelectedClassId] = useState<string>('')
  const [listScope, setListScope] = useState<'class' | 'all'>('class')
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    existing: ScanRecord
    incoming: ScanRecord
    fromLiveCamera: boolean
  } | null>(null)

  useEffect(() => {
    if (!activeExam) {
      setSelectedClassId('')
      return
    }
    let nextId = ''
    try {
      const saved = localStorage.getItem(`${CLASS_KEY_PREFIX}${activeExam.id}`)
      if (saved !== null) {
        nextId = saved === '' || rosters.some((r) => r.id === saved) ? saved : ''
      } else if (activeExam.rosterId && rosters.some((r) => r.id === activeExam.rosterId)) {
        nextId = activeExam.rosterId
      }
    } catch {
      if (activeExam.rosterId && rosters.some((r) => r.id === activeExam.rosterId)) {
        nextId = activeExam.rosterId
      }
    }
    setSelectedClassId(nextId)
  }, [activeExam?.id, activeExam?.rosterId, rosters])

  function handleSelectClass(cid: string) {
    setSelectedClassId(cid)
    if (activeExam) {
      try {
        localStorage.setItem(`${CLASS_KEY_PREFIX}${activeExam.id}`, cid)
      } catch {
        // ignore
      }
    }
  }

  function clearPendingAutoResume() {
    if (autoResumeCancelRef.current) {
      autoResumeCancelRef.current()
      autoResumeCancelRef.current = null
    }
  }

  useEffect(() => {
    return () => {
      clearPendingAutoResume()
      stopSpeech()
    }
  }, [])

  const activeRoster = useMemo(
    () => rosters.find((r) => r.id === selectedClassId),
    [rosters, selectedClassId],
  )

  const activeSpec = useMemo(
    () => (activeExam ? getExamSpec(activeExam) : null),
    [activeExam],
  )

  const examRecords = useMemo(
    () => (activeExam ? records.filter((r) => r.examId === activeExam.id) : []),
    [records, activeExam],
  )

  const classRecords = useMemo(
    () =>
      activeExam
        ? examRecords.filter((r) => resolveRecordClassId(r, activeExam) === selectedClassId)
        : [],
    [examRecords, activeExam, selectedClassId],
  )

  const hasMultipleClasses = useMemo(() => {
    if (!activeExam) return false
    const ids = new Set(examRecords.map((r) => resolveRecordClassId(r, activeExam)))
    return ids.size > 1
  }, [examRecords, activeExam])

  const keyCount = useMemo(
    () => (activeExam ? activeExam.answerKey.filter(Boolean).length : 0),
    [activeExam],
  )

  function toggleVoice() {
    setVoiceEnabled((prev) => {
      const next = !prev
      try {
        localStorage.setItem(VOICE_KEY, next ? '1' : '0')
      } catch {
        // ignore
      }
      if (!next) stopSpeech()
      return next
    })
  }

  function unlockSoundAndSpeech() {
    unlockAudio()
    unlockSpeech()
  }

  function buildRecordFromOmr(res: OmrResult, thumbnail: string, exam: Exam): ScanRecord {
    const answers = Array.from({ length: exam.numQ }, (_, i) => res.questions?.[i]?.answer ?? '')
    const statuses: ScanStatus[] = Array.from(
      { length: exam.numQ },
      (_, i) => res.questions?.[i]?.status ?? 'blank',
    )
    const seat = res.seat?.seat ?? 0
    const { score, correctCount } = gradeAnswers(answers, exam)
    const expSpec = getExamSpec(exam)
    const mismatch = res.spec ? !specEquals(res.spec, expSpec) : res.numQ !== exam.numQ
    return {
      id: uid('rec'),
      examId: exam.id,
      classId: selectedClassId,
      seat,
      answers,
      statuses,
      score,
      correctCount,
      needsReview: res.needsReview || mismatch || seat < 1 || seat > 60,
      thumbnail,
      scannedAt: Date.now(),
    }
  }

  async function processIncomingOmr(res: OmrResult, thumbnail: string, fromLiveCamera = false) {
    if (!activeExam || !activeSpec) return
    if (!res.ok) {
      playWarningBeep()
      setStatusNotice(res.reason || '未能识别到有效答题卡，请调整角度和光线重试')
      return
    }

    const incoming = buildRecordFromOmr(res, thumbnail, activeExam)
    const mismatch = res.spec ? !specEquals(res.spec, activeSpec) : res.numQ !== activeExam.numQ
    if (mismatch) {
      playWarningBeep()
      setReviewing({
        record: incoming,
        title: `卡型不符（卡为${res.numQ}题 / 考试${activeExam.numQ}题），请核对`,
      })
      return
    }

    if (incoming.needsReview) {
      playWarningBeep()
      setReviewing({ record: incoming, title: '检测到空白漏涂/多涂/座号异常，请核对' })
      return
    }

    const incomingClassId = resolveRecordClassId(incoming, activeExam)
    const existing = examRecords.find(
      (r) => resolveRecordClassId(r, activeExam) === incomingClassId && r.seat === incoming.seat,
    )
    if (existing) {
      playWarningBeep()
      setDuplicatePrompt({ existing, incoming, fromLiveCamera })
      return
    }

    await commitRecord(incoming, fromLiveCamera)
  }

  async function commitRecord(rec: ScanRecord, fromLiveCamera = false) {
    clearPendingAutoResume()
    await onSaveRecord(rec)
    playSuccessBeep()
    const seatStr = String(rec.seat).padStart(2, '0')
    const recClassId = resolveRecordClassId(rec, activeExam)
    const recRoster = rosters.find((r) => r.id === recClassId)
    const name = recRoster?.students[rec.seat]
    const classPrefix = recRoster ? `${recRoster.name} ` : ''
    const msg = `${classPrefix}${name ? `${name}（${seatStr}号）` : `座号 ${seatStr}`} · ${rec.score} 分 (${rec.correctCount}/${activeExam?.numQ ?? rec.answers.length})`
    setLastToast(msg)
    setStatusNotice(`已记录：${msg}`)
    setResultPopup(rec)

    const autoClose = () => {
      autoResumeCancelRef.current = null
      setResultPopup((cur) => (cur?.id === rec.id ? null : cur))
    }

    if (voiceEnabled) {
      autoResumeCancelRef.current = speakScore(
        name,
        rec.seat,
        rec.score,
        fromLiveCamera ? autoClose : undefined,
      )
    } else if (fromLiveCamera) {
      const tid = window.setTimeout(autoClose, 2000)
      autoResumeCancelRef.current = () => clearTimeout(tid)
    }
  }

  function handleCameraCapture(payload: ScannerCapturePayload) {
    void processIncomingOmr(payload.result, payload.thumbnail, true)
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !activeExam || !activeSpec) return
    try {
      setStatusNotice('正在识别图片…')
      const { rgba, canvas } = await imageFileToRgba(file)
      const res = recognizeCard(rgba, activeSpec)
      const thumb =
        res.ok && res.homography
          ? warpCardToCanvas(canvas, res.homography, res.spec ?? res.numQ, 420)
          : ''
      await processIncomingOmr(res, thumb, false)
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '图片处理失败')
    }
  }

  async function handleSimulateCard() {
    if (!activeExam || !activeSpec) return
    try {
      setStatusNotice('正在生成模拟涂卡并运行识别…')
      const usedSeats = new Set(classRecords.map((r) => r.seat))
      let seat = 1
      while (usedSeats.has(seat) && seat < 60) seat++
      const mock = generateMockFilledCard(activeSpec, activeExam.answerKey, seat, 0.15)
      const { rgba, canvas } = await renderMockCardCanvas(
        activeSpec,
        mock.answers,
        mock.seat,
        activeExam.title,
      )
      const res = recognizeCard(rgba, activeSpec)
      const thumb =
        res.ok && res.homography
          ? warpCardToCanvas(canvas, res.homography, res.spec ?? res.numQ, 420)
          : ''
      await processIncomingOmr(res, thumb, false)
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '模拟识别失败')
    }
  }

  if (!activeExam || !activeSpec) {
    return (
      <div className="page-content">
        <div className="card" style={{ textAlign: 'center', padding: '28px 16px' }}>
          <div style={{ fontSize: 36, marginBottom: 8 }}>📝</div>
          <h3 style={{ margin: '0 0 6px' }}>还没有任何考试</h3>
          <p className="muted" style={{ margin: '0 0 16px' }}>
            先创建一个考试并录入标准答案，或者直接生成一份 20 题示例测验体验扫码阅卷。
          </p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn btn-primary" onClick={onCreateDemoExam}>
              ✨ 一键创建 20 题示例测验
            </button>
            <button className="btn" onClick={onGoExams}>
              手动新建考试
            </button>
          </div>
        </div>
      </div>
    )
  }

  const popupSeatStr = resultPopup ? String(resultPopup.seat).padStart(2, '0') : ''
  const popupClassId = resultPopup ? resolveRecordClassId(resultPopup, activeExam) : ''
  const popupRoster = resultPopup ? rosters.find((r) => r.id === popupClassId) : undefined
  const popupClassName = resultPopup ? getRosterDisplayName(popupClassId, rosters) : ''
  const popupName = resultPopup ? popupRoster?.students[resultPopup.seat] : undefined
  const fullScore = getExamFullScore(activeExam)
  const displayedRecords = listScope === 'class' ? classRecords : examRecords

  return (
    <div className="page-content">
      {/* 当前考试与班级栏 */}
      <div className="card">
        <div className="field">
          <div className="row-between">
            <span className="field-label">当前阅卷考试</span>
            <span className="muted">满分 {fullScore} 分</span>
          </div>
          <select
            className="select"
            value={activeExam.id}
            onChange={(e) => onSelectExam(e.target.value)}
          >
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.title}（{ex.numQ}题）
              </option>
            ))}
          </select>
          <div className="muted" style={{ fontSize: 12 }}>
            {formatSpecSummary(activeExam)}
          </div>
        </div>

        <div className="field" style={{ marginTop: 10 }}>
          <div className="row-between">
            <span className="field-label">当前批改班级（可随时切换）</span>
            <span className="muted" style={{ fontSize: 12 }}>
              本班 {classRecords.length} 份 · 本场共 {examRecords.length} 份
            </span>
          </div>
          <select
            className="select"
            value={selectedClassId}
            onChange={(e) => handleSelectClass(e.target.value)}
          >
            <option value="">不关联班级名单（按 01–60 座号）</option>
            {rosters.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}（{Object.keys(r.students).length}人）
              </option>
            ))}
          </select>
          {rosters.length === 0 && (
            <div className="muted" style={{ fontSize: 12 }}>
              提示：去「统计 → 班级名单」导入多个班级名单后，同一场考试即可分班连扫。
            </div>
          )}
        </div>

        {keyCount < activeExam.numQ && (
          <div
            className="row-between"
            style={{
              marginTop: 10,
              padding: '8px 10px',
              borderRadius: 10,
              background: 'var(--warn-soft)',
              fontSize: 13,
            }}
          >
            <span>
              ⚠ 标准答案仅录入了 {keyCount}/{activeExam.numQ} 题
            </span>
            <button className="btn btn-sm" onClick={onGoExams}>
              去设置答案
            </button>
          </div>
        )}
      </div>

      {/* 主扫码控制区 */}
      <div className="card">
        <button
          className="btn btn-primary btn-lg"
          onClick={() => {
            unlockSoundAndSpeech()
            setLastToast(null)
            setScanning(true)
          }}
        >
          📷 开始连扫阅卷
        </button>

        <div className="row" style={{ marginTop: 10 }}>
          <button
            className="btn"
            style={{ flex: 1 }}
            onClick={() => {
              unlockSoundAndSpeech()
              fileInputRef.current?.click()
            }}
          >
            🖼 拍照 / 相册选图
          </button>
          <button
            className="btn btn-soft"
            style={{ flex: 1 }}
            onClick={() => {
              unlockSoundAndSpeech()
              void handleSimulateCard()
            }}
          >
            ⚡ 模拟测试卡
          </button>
        </div>

        <div className="row-between" style={{ marginTop: 10 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            每张扫完弹窗显示逐题对错并语音播报，播报完自动继续
          </span>
          <button type="button" className="btn btn-sm" onClick={toggleVoice}>
            {voiceEnabled ? '🔊 语音播报：开' : '🔇 语音播报：关'}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />

        {statusNotice && (
          <div
            style={{
              marginTop: 10,
              padding: '8px 10px',
              borderRadius: 10,
              background: 'var(--surface-alt)',
              fontSize: 13,
            }}
          >
            {statusNotice}
          </div>
        )}
      </div>

      {/* 已阅列表 */}
      <div className="card">
        <div className="card-title">
          <span>
            已阅答题卡（{displayedRecords.length} 份）
          </span>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${listScope === 'class' ? 'btn-primary' : ''}`}
              onClick={() => setListScope('class')}
            >
              {activeRoster ? activeRoster.name : '当前班'} ({classRecords.length})
            </button>
            <button
              type="button"
              className={`btn btn-sm ${listScope === 'all' ? 'btn-primary' : ''}`}
              onClick={() => setListScope('all')}
            >
              全部 ({examRecords.length})
            </button>
          </div>
        </div>

        {displayedRecords.length === 0 ? (
          <div className="muted" style={{ padding: '12px 0', textAlign: 'center' }}>
            {listScope === 'class' && examRecords.length > 0
              ? '当前班级暂无扫卡记录，点击上方按钮开始连扫或切换到「全部」查看'
              : '暂无扫卡记录，点击上方按钮开始阅卷'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {displayedRecords.map((rec) => {
              const seatStr = String(rec.seat).padStart(2, '0')
              const recCid = resolveRecordClassId(rec, activeExam)
              const recRoster = rosters.find((r) => r.id === recCid)
              const recClassName = getRosterDisplayName(recCid, rosters)
              const name = recRoster?.students[rec.seat]
              return (
                <div
                  key={rec.id}
                  className="row-between"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                  }}
                >
                  <div
                    style={{ flex: 1, cursor: 'pointer' }}
                    onClick={() =>
                      setReviewing({ record: rec, title: `查看 / 修改 座号 ${seatStr}` })
                    }
                  >
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {(listScope === 'all' || hasMultipleClasses) && (
                        <span className="badge badge-info">{recClassName}</span>
                      )}
                      <strong>座号 {seatStr}</strong>
                      {name && <span>{name}</span>}
                      {rec.needsReview && <span className="badge badge-warn">已核</span>}
                    </div>
                    <div className="muted" style={{ marginTop: 2 }}>
                      对 {rec.correctCount}/{activeExam.numQ} 题 · 点击核对明细
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <span
                      style={{
                        fontSize: 18,
                        fontWeight: 800,
                        color: 'var(--primary)',
                        minWidth: 48,
                        textAlign: 'right',
                      }}
                    >
                      {rec.score}分
                    </span>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => {
                        void onDeleteRecord(rec.id)
                      }}
                      title="删除"
                    >
                      删
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {scanning && (
        <CameraScanner
          mode="grade"
          expectedSpec={activeSpec}
          answerKey={activeExam.answerKey}
          bannerText={`${activeExam.title}${activeRoster ? ` · ${activeRoster.name}` : ''} · 本班已阅 ${classRecords.length} 份`}
          lastToast={lastToast}
          paused={Boolean(reviewing || duplicatePrompt || resultPopup)}
          voiceEnabled={voiceEnabled}
          onToggleVoice={toggleVoice}
          resetLockTrigger={resetLockTrigger}
          onCapture={handleCameraCapture}
          onFallbackUpload={() => fileInputRef.current?.click()}
          onClose={() => {
            clearPendingAutoResume()
            setResultPopup(null)
            setScanning(false)
          }}
        />
      )}

      {/* 每张扫完弹窗：显示姓名 + 成绩 + 逐题 ✓/✕，语音播报结束自动扫描下一张 */}
      {resultPopup && (
        <div className="modal-backdrop no-print" style={{ zIndex: 115 }}>
          <div className="modal-sheet">
            <div className="modal-head">
              <span>✅ 扫描完成</span>
              <span className="badge badge-ok">
                {popupRoster ? `${popupRoster.name} ` : ''}本班已阅 {classRecords.length} 份
              </span>
            </div>
            <div className="modal-body" style={{ textAlign: 'center', padding: '16px 14px' }}>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--text)' }}>
                {popupName || `座号 ${popupSeatStr}`}
              </div>
              <div className="muted" style={{ marginTop: 2 }}>
                {popupRoster ? `${popupClassName} · ` : ''}
                {popupName ? `座号 ${popupSeatStr}` : '未关联班级名单（可去统计页导入）'}
              </div>

              <div
                style={{
                  margin: '10px auto 4px',
                  padding: '10px 18px',
                  borderRadius: 14,
                  background: 'var(--primary-soft)',
                  display: 'inline-flex',
                  alignItems: 'baseline',
                  gap: 6,
                }}
              >
                <span style={{ fontSize: 38, fontWeight: 900, color: 'var(--primary)', lineHeight: 1 }}>
                  {resultPopup.score}
                </span>
                <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--primary-dark)' }}>
                  分
                </span>
              </div>

              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                答对 {resultPopup.correctCount} / {activeExam.numQ} 题
              </div>

              {/* 逐题对错网格：每题后面显示 ✓ 或 ✕ */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: 6,
                  maxHeight: 220,
                  overflowY: 'auto',
                  textAlign: 'left',
                  padding: '4px 2px',
                }}
              >
                {Array.from({ length: activeExam.numQ }, (_, idx) => {
                  const ans = resultPopup.answers[idx] || ''
                  const keyOpt = activeExam.answerKey[idx] || ''
                  const isRight = Boolean(keyOpt && ans === keyOpt)
                  const isWrong = Boolean(keyOpt && ans !== keyOpt)
                  return (
                    <div
                      key={idx}
                      style={{
                        padding: '6px 6px',
                        borderRadius: 8,
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 2,
                        background: isRight
                          ? 'var(--success-soft)'
                          : isWrong
                            ? 'var(--danger-soft)'
                            : 'var(--surface-alt)',
                        color: isRight
                          ? '#047857'
                          : isWrong
                            ? '#b91c1c'
                            : 'var(--text)',
                      }}
                    >
                      <span>
                        {idx + 1}.{ans || '空'}
                      </span>
                      <span>
                        {isRight ? '✓' : isWrong ? '✕' : ''}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="modal-foot" style={{ flexDirection: 'column', gap: 8 }}>
              {scanning && (
                <div
                  style={{
                    width: '100%',
                    textAlign: 'center',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--primary-dark)',
                    padding: '4px 0',
                  }}
                >
                  {voiceEnabled
                    ? '🔊 语音播报结束后将自动扫描下一张…'
                    : '⏱ 2 秒后将自动扫描下一张…'}
                </div>
              )}
              <div className="row" style={{ width: '100%' }}>
                {!scanning && (
                  <button
                    type="button"
                    className="btn"
                    style={{ flex: 1 }}
                    onClick={() => {
                      clearPendingAutoResume()
                      setResultPopup(null)
                    }}
                  >
                    关闭
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-soft"
                  style={{ flex: 1 }}
                  onClick={() => {
                    const rec = resultPopup
                    clearPendingAutoResume()
                    setResultPopup(null)
                    setReviewing({ record: rec, title: `查看 / 修改 座号 ${popupSeatStr}` })
                  }}
                >
                  修改 / 看明细
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ flex: 1 }}
                  onClick={async () => {
                    const id = resultPopup.id
                    clearPendingAutoResume()
                    setResultPopup(null)
                    setResetLockTrigger((v) => v + 1)
                    await onDeleteRecord(id)
                    setStatusNotice(`已撤回座号 ${popupSeatStr}，可重新扫描`)
                  }}
                >
                  撤回重扫
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {reviewing && (
        <ReviewModal
          exam={activeExam}
          roster={activeRoster}
          rosters={rosters}
          initialRecord={reviewing.record}
          title={reviewing.title}
          onSave={async (updated) => {
            setReviewing(null)
            const updatedCid = resolveRecordClassId(updated, activeExam)
            const dup = examRecords.find(
              (r) =>
                resolveRecordClassId(r, activeExam) === updatedCid &&
                r.seat === updated.seat &&
                r.id !== updated.id,
            )
            const saved = dup ? { ...updated, id: dup.id } : updated
            await onSaveRecord(saved)
            await commitRecord(saved, scanning)
          }}
          onCancel={() => setReviewing(null)}
        />
      )}

      {duplicatePrompt && (
        <div className="modal-backdrop no-print" style={{ zIndex: 115 }}>
          <div className="modal-sheet">
            <div className="modal-head">
              <span>座号重复提醒</span>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, lineHeight: 1.6 }}>
                <strong>
                  {activeRoster ? `${activeRoster.name} · ` : ''}
                  座号 {String(duplicatePrompt.incoming.seat).padStart(2, '0')}
                  {activeRoster?.students[duplicatePrompt.incoming.seat]
                    ? `（${activeRoster.students[duplicatePrompt.incoming.seat]}）`
                    : ''}
                </strong>{' '}
                已存在成绩：原成绩 <strong>{duplicatePrompt.existing.score} 分</strong>，本次扫得{' '}
                <strong>{duplicatePrompt.incoming.score} 分</strong>。请选择处理方式：
              </p>
            </div>
            <div className="modal-foot">
              <button
                className="btn"
                style={{ flex: 1 }}
                onClick={() => setDuplicatePrompt(null)}
              >
                跳过本次
              </button>
              <button
                className="btn btn-soft"
                style={{ flex: 1 }}
                onClick={() => {
                  const rec = { ...duplicatePrompt.incoming, id: duplicatePrompt.existing.id }
                  setDuplicatePrompt(null)
                  setReviewing({ record: rec, title: '核对并覆盖原成绩' })
                }}
              >
                修改座号/答案
              </button>
              <button
                className="btn btn-primary"
                style={{ flex: 1 }}
                onClick={async () => {
                  const rec = { ...duplicatePrompt.incoming, id: duplicatePrompt.existing.id }
                  const live = duplicatePrompt.fromLiveCamera
                  setDuplicatePrompt(null)
                  await commitRecord(rec, live)
                }}
              >
                覆盖原成绩
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
