import React, { useEffect, useMemo, useState } from 'react'
import { getLayout, type QuestionType } from '../lib/layout'
import {
  exportExamCsv,
  getExamFullScore,
  getExamSpec,
  getRosterDisplayName,
  parseRosterText,
  resolveRecordClassId,
  uid,
  type ClassRoster,
  type Exam,
  type ScanRecord,
} from '../lib/storage'

function typeTag(t: QuestionType): string {
  if (t === 'judge') return '判断'
  if (t === 'match') return '连线'
  return '选择'
}

interface StatsPageProps {
  exams: Exam[]
  activeExamId: string | null
  records: ScanRecord[]
  rosters: ClassRoster[]
  onSelectExam: (id: string) => void
  onSaveRoster: (roster: ClassRoster) => Promise<void>
  onDeleteRoster: (id: string) => Promise<void>
}

export const StatsPage: React.FC<StatsPageProps> = ({
  exams,
  activeExamId,
  records,
  rosters,
  onSelectExam,
  onSaveRoster,
  onDeleteRoster,
}) => {
  const [subTab, setSubTab] = useState<'stats' | 'rosters'>('stats')
  const [sortByWrong, setSortByWrong] = useState(true)
  const [classFilter, setClassFilter] = useState<string>('__ALL__')
  const [lanUrls, setLanUrls] = useState<string[]>([])
  const [showLan, setShowLan] = useState(false)

  // 班级名单编辑状态
  const [editingRoster, setEditingRoster] = useState<ClassRoster | null>(null)
  const [rosterRawText, setRosterRawText] = useState('')

  useEffect(() => {
    fetch('/__lan')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { urls?: string[] } | null) => {
        if (data?.urls?.length) setLanUrls(data.urls)
      })
      .catch(() => {})
  }, [])

  const activeExam = useMemo(
    () => exams.find((e) => e.id === activeExamId) ?? exams[0] ?? null,
    [exams, activeExamId],
  )

  useEffect(() => {
    setClassFilter('__ALL__')
  }, [activeExam?.id])

  const allExamRecords = useMemo(
    () =>
      activeExam
        ? records.filter((r) => r.examId === activeExam.id).sort((a, b) => a.seat - b.seat)
        : [],
    [records, activeExam],
  )

  const classGroups = useMemo(() => {
    if (!activeExam) return []
    const full = getExamFullScore(activeExam)
    const map = new Map<string, ScanRecord[]>()
    for (const r of allExamRecords) {
      const cid = resolveRecordClassId(r, activeExam)
      const list = map.get(cid)
      if (list) list.push(r)
      else map.set(cid, [r])
    }
    return Array.from(map.entries())
      .map(([id, recs]) => {
        const scores = recs.map((x) => x.score)
        const avg = Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
        const max = Math.max(...scores)
        const passCnt = scores.filter((s) => (full > 0 ? s / full >= 0.6 : false)).length
        const goodCnt = scores.filter((s) => (full > 0 ? s / full >= 0.85 : false)).length
        return {
          id,
          name: getRosterDisplayName(id, rosters),
          records: recs,
          count: recs.length,
          avg,
          max,
          passRate: Math.round((passCnt / recs.length) * 100),
          goodRate: Math.round((goodCnt / recs.length) * 100),
        }
      })
      .sort((a, b) => {
        if (!a.id && b.id) return 1
        if (a.id && !b.id) return -1
        return a.name.localeCompare(b.name, 'zh-CN')
      })
  }, [activeExam, allExamRecords, rosters])

  const examRecords = useMemo(() => {
    if (classFilter === '__ALL__') {
      return [...allExamRecords].sort((a, b) => {
        const ca = getRosterDisplayName(resolveRecordClassId(a, activeExam), rosters)
        const cb = getRosterDisplayName(resolveRecordClassId(b, activeExam), rosters)
        return ca.localeCompare(cb, 'zh-CN') || a.seat - b.seat
      })
    }
    return allExamRecords.filter((r) => resolveRecordClassId(r, activeExam) === classFilter)
  }, [allExamRecords, classFilter, activeExam, rosters])

  const summary = useMemo(() => {
    if (!activeExam || examRecords.length === 0) {
      return { count: 0, avg: 0, max: 0, min: 0, buckets: [0, 0, 0, 0] }
    }
    const scores = examRecords.map((r) => r.score)
    const full = getExamFullScore(activeExam)
    const buckets = [0, 0, 0, 0] // 优秀 >=85%, 良好 70-84%, 及格 60-69%, 待提高 <60%
    for (const sc of scores) {
      const pct = full > 0 ? sc / full : 0
      if (pct >= 0.85) buckets[0]++
      else if (pct >= 0.7) buckets[1]++
      else if (pct >= 0.6) buckets[2]++
      else buckets[3]++
    }
    return {
      count: scores.length,
      avg: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10,
      max: Math.max(...scores),
      min: Math.min(...scores),
      buckets,
    }
  }, [activeExam, examRecords])

  const examLayout = useMemo(
    () => (activeExam ? getLayout(getExamSpec(activeExam)) : null),
    [activeExam],
  )

  const hasMultiType = useMemo(
    () =>
      Boolean(
        examLayout &&
          (examLayout.sections.length > 1 ||
            (examLayout.sections[0] && examLayout.sections[0].type !== 'choice')),
      ),
    [examLayout],
  )

  const questionStats = useMemo(() => {
    if (!activeExam || !examLayout) return []
    const total = examRecords.length
    const list = examLayout.questions.map((q) => {
      const key = activeExam.answerKey[q.index] || ''
      const counts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, E: 0, blank: 0 }
      let correct = 0
      for (const r of examRecords) {
        const a = r.answers[q.index]
        if (a && q.options.includes(a)) counts[a]++
        else counts.blank++
        if (key && a === key) correct++
      }
      const acc = total > 0 && key ? Math.round((correct / total) * 100) : 0
      return {
        num: q.num,
        type: q.type,
        options: q.options,
        key,
        counts,
        correct,
        acc,
      }
    })
    if (sortByWrong) {
      return [...list].sort((a, b) => a.acc - b.acc || a.num - b.num)
    }
    return list
  }, [activeExam, examLayout, examRecords, sortByWrong])

  const parsedPreview = useMemo(() => parseRosterText(rosterRawText), [rosterRawText])

  function startNewRoster() {
    setEditingRoster({
      id: uid('roster'),
      name: `班级名单 ${rosters.length + 1}`,
      students: {},
      updatedAt: Date.now(),
    })
    setRosterRawText('')
  }

  function startEditRoster(r: ClassRoster) {
    setEditingRoster({ ...r, students: { ...r.students } })
    const text = Object.entries(r.students)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([seat, name]) => `${String(seat).padStart(2, '0')} ${name}`)
      .join('\n')
    setRosterRawText(text)
  }

  async function saveEditingRoster() {
    if (!editingRoster) return
    const clean: ClassRoster = {
      ...editingRoster,
      name: editingRoster.name.trim() || '未命名班级',
      students: parsedPreview,
      updatedAt: Date.now(),
    }
    await onSaveRoster(clean)
    setEditingRoster(null)
  }

  return (
    <div className="page-content">
      <div className="segmented">
        <button
          className={subTab === 'stats' ? 'active' : ''}
          onClick={() => setSubTab('stats')}
        >
          📊 学情统计
        </button>
        <button
          className={subTab === 'rosters' ? 'active' : ''}
          onClick={() => setSubTab('rosters')}
        >
          👥 班级名单 ({rosters.length})
        </button>
      </div>

      {subTab === 'stats' && (
        <>
          {!activeExam ? (
            <div className="card muted" style={{ textAlign: 'center', padding: 24 }}>
              暂无考试数据，请先创建考试并扫卡。
            </div>
          ) : (
            <>
              <div className="card">
                <div className="row-between" style={{ gap: 8 }}>
                  <select
                    className="select"
                    style={{ flex: 1 }}
                    value={activeExam.id}
                    onChange={(e) => onSelectExam(e.target.value)}
                  >
                    {exams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        {ex.title}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn btn-primary"
                    disabled={examRecords.length === 0}
                    onClick={() =>
                      exportExamCsv(
                        activeExam,
                        examRecords,
                        rosters,
                        classFilter === '__ALL__'
                          ? classGroups.length > 1
                            ? '全部班级'
                            : undefined
                          : getRosterDisplayName(classFilter, rosters),
                      )
                    }
                  >
                    ⬇ 导出 Excel
                  </button>
                </div>

                {classGroups.length > 0 && (
                  <div className="field" style={{ marginTop: 10 }}>
                    <span className="field-label">查看班级范围</span>
                    <select
                      className="select"
                      value={classFilter}
                      onChange={(e) => setClassFilter(e.target.value)}
                    >
                      <option value="__ALL__">
                        全部班级汇总（共 {allExamRecords.length} 人）
                      </option>
                      {classGroups.map((g) => (
                        <option key={g.id || '__none__'} value={g.id}>
                          {g.name}（{g.count} 人）
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="kpi-grid" style={{ marginTop: 12 }}>
                  <div className="kpi-box">
                    <div className="muted">已阅人数</div>
                    <div className="kpi-val">{summary.count}</div>
                  </div>
                  <div className="kpi-box">
                    <div className="muted">平均分</div>
                    <div className="kpi-val" style={{ color: 'var(--primary)' }}>
                      {summary.avg}
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="muted">最高分</div>
                    <div className="kpi-val" style={{ color: 'var(--success)' }}>
                      {summary.max}
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="muted">最低分</div>
                    <div className="kpi-val" style={{ color: 'var(--danger)' }}>
                      {summary.min}
                    </div>
                  </div>
                </div>

                {summary.count > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div className="field-label" style={{ marginBottom: 6 }}>
                      分数段分布（满分 {getExamFullScore(activeExam)} 分）
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {[
                        { label: '优秀 (≥85%)', cnt: summary.buckets[0], color: '#10b981' },
                        { label: '良好 (70–84%)', cnt: summary.buckets[1], color: '#3b82f6' },
                        { label: '及格 (60–69%)', cnt: summary.buckets[2], color: '#f59e0b' },
                        { label: '待提高 (<60%)', cnt: summary.buckets[3], color: '#ef4444' },
                      ].map((b) => {
                        const pct = Math.round((b.cnt / summary.count) * 100)
                        return (
                          <div key={b.label} className="row" style={{ fontSize: 12 }}>
                            <span style={{ width: 95 }}>{b.label}</span>
                            <div
                              style={{
                                flex: 1,
                                height: 10,
                                borderRadius: 99,
                                background: 'var(--surface-alt)',
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${pct}%`,
                                  height: '100%',
                                  background: b.color,
                                }}
                              />
                            </div>
                            <span style={{ width: 62, textAlign: 'right' }}>
                              {b.cnt}人 ({pct}%)
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              {classFilter === '__ALL__' && classGroups.length >= 2 && (
                <div className="card">
                  <div className="card-title">
                    <span>各班成绩对比</span>
                    <span className="muted">点击某班可筛选查看详情</span>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table
                      style={{
                        width: '100%',
                        borderCollapse: 'collapse',
                        fontSize: 13,
                      }}
                    >
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left' }}>
                          <th style={{ padding: '6px 4px' }}>班级</th>
                          <th style={{ padding: '6px 4px' }}>人数</th>
                          <th style={{ padding: '6px 4px' }}>均分</th>
                          <th style={{ padding: '6px 4px' }}>最高</th>
                          <th style={{ padding: '6px 4px' }}>及格率</th>
                          <th style={{ padding: '6px 4px', textAlign: 'right' }}>优秀率</th>
                        </tr>
                      </thead>
                      <tbody>
                        {classGroups.map((g) => (
                          <tr
                            key={g.id || '__none__'}
                            style={{
                              borderBottom: '1px solid var(--surface-alt)',
                              cursor: 'pointer',
                            }}
                            onClick={() => setClassFilter(g.id)}
                          >
                            <td style={{ padding: '7px 4px', fontWeight: 700 }}>{g.name}</td>
                            <td style={{ padding: '7px 4px' }}>{g.count}</td>
                            <td style={{ padding: '7px 4px', fontWeight: 700, color: 'var(--primary)' }}>
                              {g.avg}
                            </td>
                            <td style={{ padding: '7px 4px' }}>{g.max}</td>
                            <td style={{ padding: '7px 4px' }}>{g.passRate}%</td>
                            <td style={{ padding: '7px 4px', textAlign: 'right' }}>{g.goodRate}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {examRecords.length > 0 && (
                <>
                  <div className="card">
                    <div className="card-title">
                      <span>逐题正确率与选项分布</span>
                      <button
                        className="btn btn-sm"
                        onClick={() => setSortByWrong((v) => !v)}
                      >
                        {sortByWrong ? '已按错题优先' : '已按题号排序'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {questionStats.map((q) => (
                        <div
                          key={q.num}
                          style={{
                            padding: '8px 10px',
                            borderRadius: 10,
                            background: 'var(--surface-alt)',
                          }}
                        >
                          <div className="row-between" style={{ marginBottom: 4 }}>
                            <strong style={{ fontSize: 13 }}>
                              第 {q.num} 题
                              {hasMultiType && (
                                <span className="muted" style={{ fontWeight: 500, marginLeft: 4 }}>
                                  [{typeTag(q.type)}]
                                </span>
                              )}{' '}
                              {q.key && (
                                <span className="muted" style={{ fontWeight: 500 }}>
                                  (标答 {q.key})
                                </span>
                              )}
                            </strong>
                            <span
                              className={`badge ${
                                q.acc >= 80 ? 'badge-ok' : q.acc >= 60 ? 'badge-warn' : 'badge-danger'
                              }`}
                            >
                              正确率 {q.acc}%
                            </span>
                          </div>
                          <div className="row" style={{ gap: 10, fontSize: 12 }}>
                            {q.options.map((opt) => {
                              const isKey = q.key === opt
                              const cnt = q.counts[opt] ?? 0
                              return (
                                <span
                                  key={opt}
                                  style={{
                                    fontWeight: isKey ? 700 : 500,
                                    color: isKey ? '#047857' : 'var(--text-muted)',
                                  }}
                                >
                                  {opt}: {cnt}人
                                </span>
                              )
                            })}
                            {q.counts.blank > 0 && (
                              <span style={{ color: '#b45309' }}>空: {q.counts.blank}</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="card">
                    <div className="card-title">
                      <span>
                        成绩明细表（
                        {classFilter === '__ALL__'
                          ? '全部班级'
                          : getRosterDisplayName(classFilter, rosters)}
                        ）
                      </span>
                      <span className="muted">共 {examRecords.length} 人</span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table
                        style={{
                          width: '100%',
                          borderCollapse: 'collapse',
                          fontSize: 13,
                        }}
                      >
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left' }}>
                            {classFilter === '__ALL__' && classGroups.length >= 2 && (
                              <th style={{ padding: '6px 4px' }}>班级</th>
                            )}
                            <th style={{ padding: '6px 4px' }}>座号</th>
                            <th style={{ padding: '6px 4px' }}>姓名</th>
                            <th style={{ padding: '6px 4px' }}>答对</th>
                            <th style={{ padding: '6px 4px', textAlign: 'right' }}>得分</th>
                          </tr>
                        </thead>
                        <tbody>
                          {examRecords.map((r) => {
                            const cid = resolveRecordClassId(r, activeExam)
                            const rRoster = rosters.find((x) => x.id === cid)
                            const rClassName = getRosterDisplayName(cid, rosters)
                            return (
                              <tr key={r.id} style={{ borderBottom: '1px solid var(--surface-alt)' }}>
                                {classFilter === '__ALL__' && classGroups.length >= 2 && (
                                  <td style={{ padding: '7px 4px', fontSize: 12 }} className="muted">
                                    {rClassName}
                                  </td>
                                )}
                                <td style={{ padding: '7px 4px', fontWeight: 600 }}>
                                  {String(r.seat).padStart(2, '0')}
                                </td>
                                <td style={{ padding: '7px 4px' }}>
                                  {rRoster?.students[r.seat] || '-'}
                                </td>
                                <td style={{ padding: '7px 4px' }}>
                                  {r.correctCount}/{activeExam.numQ}
                                </td>
                                <td
                                  style={{
                                    padding: '7px 4px',
                                    textAlign: 'right',
                                    fontWeight: 700,
                                    color: 'var(--primary)',
                                  }}
                                >
                                  {r.score}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}

      {subTab === 'rosters' && (
        <>
          {editingRoster ? (
            <div className="card">
              <div className="card-title">
                <span>编辑班级名单</span>
                <button className="btn btn-sm" onClick={() => setEditingRoster(null)}>
                  取消
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="field">
                  <span className="field-label">班级名称</span>
                  <input
                    className="input"
                    value={editingRoster.name}
                    onChange={(e) =>
                      setEditingRoster({ ...editingRoster, name: e.target.value })
                    }
                    placeholder="例如：八年3班"
                  />
                </div>
                <div className="field">
                  <span className="field-label">
                    批量粘贴名单（支持“01 张三”或直接每行一个姓名自动按 1..60 编号）
                  </span>
                  <textarea
                    className="textarea"
                    rows={8}
                    value={rosterRawText}
                    onChange={(e) => setRosterRawText(e.target.value)}
                    placeholder={'01 张三\n02 李四\n03 王五'}
                  />
                </div>
                <div className="muted">
                  已识别 {Object.keys(parsedPreview).length} 名学生：
                  {Object.entries(parsedPreview)
                    .slice(0, 6)
                    .map(([s, n]) => `${String(s).padStart(2, '0')}${n}`)
                    .join('、')}
                  {Object.keys(parsedPreview).length > 6 ? ' …' : ''}
                </div>
                <div className="row">
                  <button
                    className="btn"
                    style={{ flex: 1 }}
                    onClick={() => setEditingRoster(null)}
                  >
                    返回
                  </button>
                  <button
                    className="btn btn-primary"
                    style={{ flex: 2 }}
                    onClick={saveEditingRoster}
                  >
                    保存名单
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="row-between">
                <strong style={{ fontSize: 15 }}>已保存名单（{rosters.length}）</strong>
                <button className="btn btn-primary" onClick={startNewRoster}>
                  ＋ 新建班级名单
                </button>
              </div>

              {rosters.length === 0 ? (
                <div className="card muted" style={{ textAlign: 'center', padding: 24 }}>
                  暂未导入班级名单。不导入也可直接按 01–60 座号阅卷；导入后成绩单和语音提示会自动显示姓名。
                </div>
              ) : (
                rosters.map((r) => (
                  <div key={r.id} className="card">
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <strong>{r.name}</strong>
                      <span className="badge badge-info">
                        {Object.keys(r.students).length} 人
                      </span>
                    </div>
                    <div className="muted" style={{ marginBottom: 10 }}>
                      {Object.entries(r.students)
                        .slice(0, 5)
                        .map(([s, n]) => `${String(s).padStart(2, '0')}${n}`)
                        .join('、')}
                      {Object.keys(r.students).length > 5 ? ' …' : ''}
                    </div>
                    <div className="row">
                      <button className="btn btn-sm" onClick={() => startEditRoster(r)}>
                        编辑 / 粘贴名单
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          if (window.confirm(`确认删除名单「${r.name}」吗？`)) {
                            void onDeleteRoster(r.id)
                          }
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))
              )}
            </>
          )}
        </>
      )}

      {/* iPhone 局域网测试连接小助手 */}
      <div className="card">
        <div
          className="row-between"
          style={{ cursor: 'pointer' }}
          onClick={() => setShowLan((v) => !v)}
        >
          <span style={{ fontWeight: 700, fontSize: 14 }}>📱 iPhone 局域网测试与离线安装说明</span>
          <span className="muted">{showLan ? '收起 ▲' : '展开 ▼'}</span>
        </div>
        {showLan && (
          <div style={{ marginTop: 10, fontSize: 13, lineHeight: 1.6 }}>
            {lanUrls.length > 0 && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'var(--primary-soft)',
                  marginBottom: 8,
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--primary-dark)' }}>
                  当前局域网 HTTPS 地址（iPhone 连同一 Wi-Fi 打开）：
                </div>
                {lanUrls.map((u) => (
                  <div key={u} style={{ fontFamily: 'monospace', marginTop: 3 }}>
                    {u}
                  </div>
                ))}
              </div>
            )}
            <div>1. 本地测试时 Safari 会提示自签名证书，点「显示详细信息」→「访问此网站」即可正常调摄像头。</div>
            <div>2. 如需添加到 iPhone 主屏幕像原生 App 一样完全离线运行，建议将打包后的 dist 部署到免费 HTTPS 托管平台（Cloudflare Pages / Vercel / GitHub Pages），用 Safari 点「分享 → 添加到主屏幕」即可。</div>
          </div>
        )}
      </div>
    </div>
  )
}
