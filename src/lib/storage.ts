import { blobToBase64, hasAndroidShare } from './androidBridge'
import {
  CHOICE_OPTIONS,
  MAX_Q,
  getLayout,
  normalizeSpec,
  type CardSpec,
  type QuestionType,
} from './layout'

export interface ClassRoster {
  id: string
  name: string
  /** 座号 (1..60) -> 学生姓名 */
  students: Record<number, string>
  updatedAt: number
}

export interface Exam {
  id: string
  title: string
  numQ: number
  pointsPerQ: number
  /** 题型分布（未设置时视为纯选择题） */
  choiceCount?: number
  judgeCount?: number
  matchCount?: number
  /** 分题型分值（未设置时回退到 pointsPerQ） */
  choicePoints?: number
  judgePoints?: number
  matchPoints?: number
  /** 标准答案数组，长度为 numQ */
  answerKey: string[]
  rosterId?: string
  createdAt: number
  updatedAt: number
}

export type ScanStatus = 'ok' | 'blank' | 'multi' | 'low'

export interface ScanRecord {
  id: string
  examId: string
  /** 所属班级名单 ID（支持同一场考试按不同班级批改与汇总；'' 表示未关联名单） */
  classId?: string
  seat: number
  answers: string[]
  statuses: ScanStatus[]
  score: number
  correctCount: number
  needsReview: boolean
  /** 拉平缩略图 JPEG DataURL */
  thumbnail?: string
  scannedAt: number
}

export function resolveRecordClassId(rec: ScanRecord, exam?: Exam | null): string {
  if (rec.classId !== undefined) return rec.classId
  return exam?.rosterId ?? ''
}

export function getRosterDisplayName(classId: string, rosters: ClassRoster[]): string {
  if (!classId) return '未分班'
  return rosters.find((r) => r.id === classId)?.name ?? '已删班级'
}

const DB_NAME = 'quick-omr-db'
const DB_VERSION = 1
const STORES = ['exams', 'records', 'rosters'] as const

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('exams')) {
        db.createObjectStore('exams', { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('records')) {
        const store = db.createObjectStore('records', { keyPath: 'id' })
        store.createIndex('examId', 'examId', { unique: false })
      }
      if (!db.objectStoreNames.contains('rosters')) {
        db.createObjectStore('rosters', { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function getAllFrom<T>(storeName: (typeof STORES)[number]): Promise<T[]> {
  const db = await openDb()
  const tx = db.transaction(storeName, 'readonly')
  return reqPromise(tx.objectStore(storeName).getAll() as IDBRequest<T[]>)
}

async function putInto<T>(storeName: (typeof STORES)[number], item: T): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(storeName, 'readwrite')
  await reqPromise(tx.objectStore(storeName).put(item))
}

async function deleteFrom(storeName: (typeof STORES)[number], id: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(storeName, 'readwrite')
  await reqPromise(tx.objectStore(storeName).delete(id))
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export async function listExams(): Promise<Exam[]> {
  const list = await getAllFrom<Exam>('exams')
  return list.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function saveExam(exam: Exam): Promise<void> {
  await putInto('exams', exam)
}

export async function deleteExam(id: string): Promise<void> {
  await deleteFrom('exams', id)
  const recs = await listRecordsByExam(id)
  if (recs.length === 0) return
  const db = await openDb()
  const tx = db.transaction('records', 'readwrite')
  const store = tx.objectStore('records')
  for (const r of recs) store.delete(r.id)
}

export async function listRecordsByExam(examId: string): Promise<ScanRecord[]> {
  const db = await openDb()
  const tx = db.transaction('records', 'readonly')
  const idx = tx.objectStore('records').index('examId')
  const recs = await reqPromise(idx.getAll(examId) as IDBRequest<ScanRecord[]>)
  return recs.sort((a, b) => b.scannedAt - a.scannedAt)
}

export async function listAllRecords(): Promise<ScanRecord[]> {
  const list = await getAllFrom<ScanRecord>('records')
  return list.sort((a, b) => b.scannedAt - a.scannedAt)
}

export async function saveRecord(record: ScanRecord): Promise<void> {
  await putInto('records', record)
}

export async function deleteRecord(id: string): Promise<void> {
  await deleteFrom('records', id)
}

export async function listRosters(): Promise<ClassRoster[]> {
  const list = await getAllFrom<ClassRoster>('rosters')
  return list.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function saveRoster(roster: ClassRoster): Promise<void> {
  await putInto('rosters', roster)
}

export async function deleteRoster(id: string): Promise<void> {
  await deleteFrom('rosters', id)
}

export function getExamSpec(exam: Exam): CardSpec {
  if (
    exam.choiceCount != null ||
    exam.judgeCount != null ||
    exam.matchCount != null
  ) {
    return normalizeSpec({
      choiceCount: exam.choiceCount ?? 0,
      judgeCount: exam.judgeCount ?? 0,
      matchCount: exam.matchCount ?? 0,
    })
  }
  return normalizeSpec(exam.numQ)
}

export function getExamPoints(exam: Exam): { choice: number; judge: number; match: number } {
  const base = Math.max(0.5, exam.pointsPerQ || 1)
  return {
    choice: Math.max(0.5, exam.choicePoints ?? base),
    judge: Math.max(0.5, exam.judgePoints ?? base),
    match: Math.max(0.5, exam.matchPoints ?? base),
  }
}

export function getQuestionPoints(exam: Exam, type: QuestionType): number {
  const pts = getExamPoints(exam)
  if (type === 'judge') return pts.judge
  if (type === 'match') return pts.match
  return pts.choice
}

export function getExamFullScore(exam: Exam): number {
  const spec = getExamSpec(exam)
  const pts = getExamPoints(exam)
  const sum =
    spec.choiceCount * pts.choice +
    spec.judgeCount * pts.judge +
    spec.matchCount * pts.match
  return Math.round(sum * 100) / 100
}

export function formatSpecSummary(exam: Exam): string {
  const spec = getExamSpec(exam)
  const pts = getExamPoints(exam)
  const parts: string[] = []
  if (spec.choiceCount > 0) parts.push(`选择${spec.choiceCount}题(${pts.choice}分)`)
  if (spec.judgeCount > 0) parts.push(`判断${spec.judgeCount}题(${pts.judge}分)`)
  if (spec.matchCount > 0) parts.push(`连线${spec.matchCount}题(${pts.match}分)`)
  return parts.join(' + ')
}

/** 判分：按每道题所属题型分值逐题累加 */
export function gradeAnswers(
  answers: string[],
  examOrKey: Exam | string[],
  pointsPerQ = 1,
): { score: number; correctCount: number } {
  if (Array.isArray(examOrKey)) {
    let correctCount = 0
    const n = Math.min(answers.length, examOrKey.length)
    for (let i = 0; i < n; i++) {
      if (examOrKey[i] && answers[i] === examOrKey[i]) {
        correctCount++
      }
    }
    const score = Math.round(correctCount * pointsPerQ * 100) / 100
    return { score, correctCount }
  }

  const exam = examOrKey
  const L = getLayout(getExamSpec(exam))
  let correctCount = 0
  let totalScore = 0
  for (const q of L.questions) {
    const keyOpt = exam.answerKey[q.index]
    if (keyOpt && answers[q.index] === keyOpt) {
      correctCount++
      totalScore += getQuestionPoints(exam, q.type)
    }
  }
  return { score: Math.round(totalScore * 100) / 100, correctCount }
}

/** 从字母串解析标准答案（支持 A–E），按题型有效选项过滤 */
export function parseAnswerString(text: string, numQ: number): string[] {
  const letters = text
    .toUpperCase()
    .replace(/[^ABCDE]/g, '')
    .slice(0, numQ)
  return Array.from({ length: numQ }, (_, i) => letters[i] ?? '')
}

export function parseAnswerStringForSpec(text: string, spec: CardSpec): {
  choiceKey: string[]
  judgeKey: string[]
  matchKey: string[]
} {
  const letters = text.toUpperCase().replace(/[^ABCDE]/g, '').split('')
  let cursor = 0
  const take = (cnt: number, valid: readonly string[]) =>
    Array.from({ length: cnt }, () => {
      const ch = letters[cursor++] ?? ''
      return valid.includes(ch) ? ch : ''
    })
  return {
    choiceKey: take(spec.choiceCount, ['A', 'B', 'C', 'D']),
    judgeKey: take(spec.judgeCount, ['A', 'B']),
    matchKey: take(spec.matchCount, ['A', 'B', 'C', 'D', 'E']),
  }
}

/**
 * 解析粘贴的班级名单文本。支持：
 * - "01 张三" / "1\t张三" / "1,张三" / "1、张三"
 * - 每行仅一个姓名（自动按 1..60 顺序编号）
 */
export function parseRosterText(text: string): Record<number, string> {
  const students: Record<number, string> = {}
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  let autoSeat = 1
  for (const line of lines) {
    const m = line.match(/^(\d{1,2})[\s,，、.:：\t-]+(.+)$/)
    if (m) {
      const seat = parseInt(m[1], 10)
      const name = m[2].trim()
      if (seat >= 1 && seat <= 60 && name) {
        students[seat] = name
        autoSeat = Math.max(autoSeat, seat + 1)
      }
    } else {
      while (autoSeat <= 60 && students[autoSeat]) autoSeat++
      if (autoSeat <= 60) {
        students[autoSeat] = line
        autoSeat++
      }
    }
  }
  return students
}

/** 导出考试成绩单与每题作答明细为 Excel 可直接打开的 UTF-8 BOM CSV */
export function exportExamCsv(
  exam: Exam,
  records: ScanRecord[],
  rostersOrSingle?: ClassRoster | ClassRoster[],
  scopeLabel?: string,
): void {
  const rosters = Array.isArray(rostersOrSingle)
    ? rostersOrSingle
    : rostersOrSingle
      ? [rostersOrSingle]
      : []
  const sorted = [...records].sort((a, b) => {
    const ca = getRosterDisplayName(resolveRecordClassId(a, exam), rosters)
    const cb = getRosterDisplayName(resolveRecordClassId(b, exam), rosters)
    return ca.localeCompare(cb, 'zh-CN') || a.seat - b.seat
  })
  const L = getLayout(getExamSpec(exam))
  const hasMultiType = L.sections.length > 1 || (L.sections[0] && L.sections[0].type !== 'choice')
  const typeTag = (t: QuestionType) => (t === 'judge' ? '[判断]' : t === 'match' ? '[连线]' : '[选择]')

  const qHeaders = L.questions.map((q) => {
    const prefix = hasMultiType ? `${typeTag(q.type)}` : ''
    return `第${q.num}题${prefix}(${exam.answerKey[q.index] || '-'})`
  })
  const headers = ['班级', '座号', '姓名', '得分', '答对题数', '状态', ...qHeaders]

  const csvCell = (v: string | number) => {
    const s = String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }

  const rows: string[] = [headers.map(csvCell).join(',')]
  for (const r of sorted) {
    const cid = resolveRecordClassId(r, exam)
    const roster = rosters.find((x) => x.id === cid)
    const className = getRosterDisplayName(cid, rosters)
    const seatStr = String(r.seat).padStart(2, '0')
    const name = roster?.students[r.seat] ?? ''
    const statusLabel = r.needsReview ? '待核对' : '正常'
    const qVals = L.questions.map((q) => r.answers[q.index] || '空')
    rows.push(
      [className, seatStr, name, r.score, r.correctCount, statusLabel, ...qVals].map(csvCell).join(','),
    )
  }

  // 末尾增加每题正确率统计行
  if (sorted.length > 0) {
    const avgScore =
      Math.round((sorted.reduce((s, r) => s + r.score, 0) / sorted.length) * 100) / 100
    const accRow = L.questions.map((q) => {
      const k = exam.answerKey[q.index]
      if (!k) return '-'
      const ok = sorted.filter((r) => r.answers[q.index] === k).length
      return `${Math.round((ok / sorted.length) * 100)}%`
    })
    rows.push(
      ['汇总', '', `共${sorted.length}人`, `均分${avgScore}`, '', '', ...accRow].map(csvCell).join(','),
    )
  }

  const bom = '\uFEFF'
  const blob = new Blob([bom + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' })
  const safeTitle = (exam.title || '成绩单').replace(/[\\/:*?"<>|]/g, '_')
  const safeScope = scopeLabel ? `_${scopeLabel.replace(/[\\/:*?"<>|]/g, '_')}` : ''
  const filename = `${safeTitle}${safeScope}_成绩明细.csv`

  if (hasAndroidShare()) {
    void blobToBase64(blob)
      .then((b64) => window.AndroidNative?.shareFile?.(b64, filename, 'text/csv'))
      .catch(() => {})
    return
  }

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function createDemoExam(): Exam {
  const numQ = 20
  const key = Array.from({ length: numQ }, (_, i) => CHOICE_OPTIONS[(i * 3 + 1) % 4])
  const now = Date.now()
  return {
    id: uid('exam'),
    title: '课堂随堂小测（20题示例）',
    numQ,
    pointsPerQ: 5,
    choiceCount: 20,
    judgeCount: 0,
    matchCount: 0,
    choicePoints: 5,
    judgePoints: 2,
    matchPoints: 2,
    answerKey: key,
    createdAt: now,
    updatedAt: now,
  }
}

export function clampNumQ(v: number): number {
  return Math.max(1, Math.min(MAX_Q, Math.round(v || 1)))
}
