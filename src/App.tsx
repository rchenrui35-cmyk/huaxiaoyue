import React, { useEffect, useMemo, useState } from 'react'
import { CardPage } from './pages/CardPage'
import { ExamsPage } from './pages/ExamsPage'
import { ScanPage } from './pages/ScanPage'
import { StatsPage } from './pages/StatsPage'
import {
  createDemoExam,
  deleteExam,
  deleteRecord,
  deleteRoster,
  getExamSpec,
  listAllRecords,
  listExams,
  listRosters,
  saveExam,
  saveRecord,
  saveRoster,
  type ClassRoster,
  type Exam,
  type ScanRecord,
} from './lib/storage'

type Tab = 'scan' | 'exams' | 'card' | 'stats'

const ACTIVE_EXAM_KEY = 'quick-omr-active-exam'

export const App: React.FC = () => {
  const [tab, setTab] = useState<Tab>('scan')
  const [loading, setLoading] = useState(true)
  const [exams, setExams] = useState<Exam[]>([])
  const [records, setRecords] = useState<ScanRecord[]>([])
  const [rosters, setRosters] = useState<ClassRoster[]>([])
  const [activeExamId, setActiveExamId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACTIVE_EXAM_KEY)
    } catch {
      return null
    }
  })

  useEffect(() => {
    let alive = true
    Promise.all([listExams(), listAllRecords(), listRosters()]).then(([ex, rec, ros]) => {
      if (!alive) return
      setExams(ex)
      setRecords(rec)
      setRosters(ros)
      setActiveExamId((prev) => {
        if (prev && ex.some((e) => e.id === prev)) return prev
        return ex[0]?.id ?? null
      })
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [])

  function selectExam(id: string) {
    setActiveExamId(id)
    try {
      localStorage.setItem(ACTIVE_EXAM_KEY, id)
    } catch {
      // ignore
    }
  }

  const activeExam = useMemo(
    () => exams.find((e) => e.id === activeExamId) ?? exams[0] ?? null,
    [exams, activeExamId],
  )

  async function handleCreateDemoExam() {
    const demo = createDemoExam()
    await saveExam(demo)
    setExams((prev) => [demo, ...prev])
    selectExam(demo.id)
  }

  async function handleSaveExam(exam: Exam) {
    await saveExam(exam)
    setExams((prev) => {
      const idx = prev.findIndex((e) => e.id === exam.id)
      const next = idx >= 0 ? prev.map((e) => (e.id === exam.id ? exam : e)) : [exam, ...prev]
      return next.sort((a, b) => b.updatedAt - a.updatedAt)
    })
  }

  async function handleDeleteExam(id: string) {
    await deleteExam(id)
    setExams((prev) => {
      const next = prev.filter((e) => e.id !== id)
      if (activeExamId === id) {
        selectExam(next[0]?.id ?? '')
      }
      return next
    })
    setRecords((prev) => prev.filter((r) => r.examId !== id))
  }

  async function handleSaveRecord(rec: ScanRecord) {
    await saveRecord(rec)
    setRecords((prev) => {
      const idx = prev.findIndex((r) => r.id === rec.id)
      const next = idx >= 0 ? prev.map((r) => (r.id === rec.id ? rec : r)) : [rec, ...prev]
      return next.sort((a, b) => b.scannedAt - a.scannedAt)
    })
  }

  async function handleDeleteRecord(id: string) {
    await deleteRecord(id)
    setRecords((prev) => prev.filter((r) => r.id !== id))
  }

  async function handleSaveRoster(roster: ClassRoster) {
    await saveRoster(roster)
    setRosters((prev) => {
      const idx = prev.findIndex((r) => r.id === roster.id)
      const next = idx >= 0 ? prev.map((r) => (r.id === roster.id ? roster : r)) : [roster, ...prev]
      return next.sort((a, b) => b.updatedAt - a.updatedAt)
    })
  }

  async function handleDeleteRoster(id: string) {
    await deleteRoster(id)
    setRosters((prev) => prev.filter((r) => r.id !== id))
  }

  return (
    <div className="app-shell">
      <header className="app-header no-print">
        <div className="app-brand">
          <div className="app-brand-badge">花</div>
          <span>花小阅</span>
        </div>
        <span className="badge badge-ok">纯离线本地存储</span>
      </header>

      <main style={{ flex: 1 }}>
        {loading ? (
          <div className="page-content">
            <div className="card muted" style={{ textAlign: 'center', padding: 24 }}>
              正在加载本地数据…
            </div>
          </div>
        ) : (
          <>
            {tab === 'scan' && (
              <ScanPage
                exams={exams}
                activeExam={activeExam}
                records={records}
                rosters={rosters}
                onSelectExam={selectExam}
                onCreateDemoExam={handleCreateDemoExam}
                onGoExams={() => setTab('exams')}
                onSaveRecord={handleSaveRecord}
                onDeleteRecord={handleDeleteRecord}
              />
            )}
            {tab === 'exams' && (
              <ExamsPage
                exams={exams}
                activeExamId={activeExam?.id ?? null}
                rosters={rosters}
                onSelectExam={selectExam}
                onSaveExam={handleSaveExam}
                onDeleteExam={handleDeleteExam}
                onGoScan={() => setTab('scan')}
              />
            )}
            {tab === 'card' && (
              <CardPage
                defaultTitle={activeExam?.title || '标准化答题卡'}
                defaultSpec={activeExam ? getExamSpec(activeExam) : undefined}
              />
            )}
            {tab === 'stats' && (
              <StatsPage
                exams={exams}
                activeExamId={activeExam?.id ?? null}
                records={records}
                rosters={rosters}
                onSelectExam={selectExam}
                onSaveRoster={handleSaveRoster}
                onDeleteRoster={handleDeleteRoster}
              />
            )}
          </>
        )}
      </main>

      <nav className="bottom-nav no-print" aria-label="主导航">
        <button
          className={`nav-item ${tab === 'scan' ? 'active' : ''}`}
          onClick={() => setTab('scan')}
        >
          <span style={{ fontSize: 18 }}>📷</span>
          <span>阅卷</span>
        </button>
        <button
          className={`nav-item ${tab === 'exams' ? 'active' : ''}`}
          onClick={() => setTab('exams')}
        >
          <span style={{ fontSize: 18 }}>📝</span>
          <span>考试</span>
        </button>
        <button
          className={`nav-item ${tab === 'card' ? 'active' : ''}`}
          onClick={() => setTab('card')}
        >
          <span style={{ fontSize: 18 }}>🖨</span>
          <span>答题卡</span>
        </button>
        <button
          className={`nav-item ${tab === 'stats' ? 'active' : ''}`}
          onClick={() => setTab('stats')}
        >
          <span style={{ fontSize: 18 }}>📊</span>
          <span>统计</span>
        </button>
      </nav>
    </div>
  )
}
