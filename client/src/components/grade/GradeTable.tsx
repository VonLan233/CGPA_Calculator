import { Fragment, useState, useMemo } from 'react';
import { useGradeStore } from '../../store/useGradeStore';
import type { GradeStatus, LetterGrade } from '../../types/grade';
import {
  GRADE_POINT_MAP,
  ALL_GRADE_POINTS,
  gradePointToLetterGrade,
  compareSemesters,
  formatSemesterLabel,
  isGradeCountedInCGPA,
  isPassFailGradeFailed,
} from '../../types/grade';
import { calculateCGPA } from '../../utils/cgpaCalculator';

type TableFilter = 'all' | 'low' | 'non_gpa';

const STATUS_OPTIONS: { value: GradeStatus; label: string }[] = [
  { value: 'graded', label: '计绩点' },
  { value: 'credit_transfer', label: '转学分 CT' },
  { value: 'pass_fail', label: '通过 P' },
  { value: 'exempt', label: '免修 EX' },
  { value: 'excluded_transfer', label: '未转入(不计)' },
];

export function GradeTable() {
  const { grades, removeGrade, updateGrade } = useGradeStore();
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<TableFilter>('all');

  const filteredGrades = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return grades.filter((g) => {
      if (filterMode === 'low' && (!isGradeCountedInCGPA(g) || g.gradePoint >= 3.0)) {
        return false;
      }
      if (filterMode === 'non_gpa' && isGradeCountedInCGPA(g)) {
        return false;
      }
      if (q) {
        const inName = g.courseName.toLowerCase().includes(q);
        const inCode = (g.courseCode || '').toLowerCase().includes(q);
        const inSem = (g.semester || '').toLowerCase().includes(q);
        return inName || inCode || inSem;
      }
      return true;
    });
  }, [grades, searchQuery, filterMode]);

  if (grades.length === 0) {
    return null;
  }

  const getGradeStyle = (gp: number) => {
    if (gp >= 3.7) return 'bg-emerald-50 text-emerald-700';
    if (gp >= 3.0) return 'bg-blue-50 text-blue-700';
    if (gp >= 2.0) return 'bg-amber-50 text-amber-700';
    return 'bg-red-50 text-red-700';
  };

  const getStatusStyle = (status?: GradeStatus) => {
    switch (status) {
      case 'credit_transfer':
        return 'bg-violet-50 text-violet-700';
      case 'pass_fail':
      case 'exempt':
        return 'bg-teal-50 text-teal-700';
      case 'excluded_transfer':
        return 'bg-gray-100 text-gray-500';
      default:
        return 'bg-gray-50 text-gray-500';
    }
  };

  const handleGradePointChange = (id: string, newGP: number) => {
    const newLetter: LetterGrade = gradePointToLetterGrade(newGP);
    updateGrade(id, {
      letterGrade: newLetter,
      gradePoint: GRADE_POINT_MAP[newLetter],
      gradeStatus: 'graded',
    });
  };

  const handleStatusChange = (id: string, status: GradeStatus) => {
    const rawMap: Partial<Record<GradeStatus, string>> = {
      credit_transfer: 'CT',
      pass_fail: 'P',
      exempt: 'EX',
      excluded_transfer: '未转入',
    };
    updateGrade(id, {
      gradeStatus: status,
      rawGradeText: status === 'graded' ? undefined : rawMap[status],
    });
  };

  // Group filtered grades by formatted semester label
  const grouped = filteredGrades.reduce<Record<string, typeof grades>>((acc, g) => {
    const sem = g.semester ? formatSemesterLabel(g.semester) || g.semester : '未分类';
    (acc[sem] ||= []).push(g);
    return acc;
  }, {});

  // 按学期倒序排列（最新学期在最上面，未分类在末尾）
  const semesters = Object.keys(grouped).sort((a, b) => {
    if (a === '未分类') return 1;
    if (b === '未分类') return -1;
    return compareSemesters(b, a);
  });
  const showSemesterHeaders = semesters.length > 1 || (semesters.length === 1 && semesters[0] !== '未分类');

  const nonGpaCount = grades.filter((g) => !isGradeCountedInCGPA(g)).length;

  return (
    <div className="rounded-2xl bg-white border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-gray-900">成绩列表</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              共 {grades.length} 门{filteredGrades.length !== grades.length ? `（显示 ${filteredGrades.length} 门）` : ''} · 支持修改绩点及转学分/Pass 状态
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {(
              [
                { key: 'all', label: '全部' },
                { key: 'low', label: '< 3.0' },
                ...(nonGpaCount > 0 ? [{ key: 'non_gpa' as const, label: `不计绩点 (${nonGpaCount})` }] : []),
              ] as { key: TableFilter; label: string }[]
            ).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilterMode(f.key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  filterMode === f.key
                    ? 'bg-primary-600 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="搜索课程名、课号或学期..."
          className="w-full px-3 py-1.5 text-xs border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
        />
      </div>

      <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
        {filteredGrades.length === 0 ? (
          <div className="p-8 text-center text-xs text-gray-400">没有匹配的课程记录</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-gray-50/95 backdrop-blur-sm z-10">
              <tr>
                <th className="px-4 py-2.5 text-left text-xs font-medium text-gray-500">课程</th>
                <th className="px-3 py-2.5 text-center text-xs font-medium text-gray-500">学分</th>
                <th className="px-3 py-2.5 text-center text-xs font-medium text-gray-500">性质</th>
                <th className="px-3 py-2.5 text-center text-xs font-medium text-gray-500">绩点</th>
                <th className="px-3 py-2.5 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {semesters.map((sem) => {
                const semGrades = grouped[sem];
                const semStats = calculateCGPA(semGrades);
                const semTotalCredits = semGrades
                  .filter((g) => g.gradeStatus !== 'excluded_transfer')
                  .reduce((s, g) => s + g.credits, 0);
                return (
                  <Fragment key={sem}>
                    {showSemesterHeaders && (
                      <tr>
                        <td colSpan={5} className="px-4 py-2 bg-slate-50 border-y border-gray-100">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-gray-600 uppercase tracking-wider">
                              {sem}
                            </span>
                            <span className="text-[11px] text-gray-400">
                              {semGrades.length} 门 · {semTotalCredits} 学分
                              {semStats.totalCredits > 0 && (
                                <>
                                  {' '}· 学期 GPA{' '}
                                  <span className="font-semibold text-gray-600">
                                    {semStats.cgpa.toFixed(2)}
                                  </span>
                                </>
                              )}
                            </span>
                          </div>
                        </td>
                      </tr>
                    )}
                    {semGrades.map((grade) => {
                      const counted = isGradeCountedInCGPA(grade);
                      const status: GradeStatus = grade.gradeStatus || 'graded';
                      return (
                        <tr
                          key={grade.id}
                          className={`group hover:bg-primary-50/30 transition-colors ${
                            status === 'excluded_transfer' ? 'opacity-55' : ''
                          }`}
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="font-medium text-gray-900 text-sm leading-tight">
                                {grade.courseName}
                              </p>
                              {grade.isRetake && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-600 flex-shrink-0">
                                  重修
                                </span>
                              )}
                            </div>
                            {grade.courseCode && (
                              <p className="text-[11px] text-gray-400 font-mono mt-0.5">
                                {grade.courseCode}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-3 text-center text-gray-600">{grade.credits}</td>
                          <td className="px-3 py-3 text-center">
                            <select
                              value={status}
                              onChange={(e) =>
                                handleStatusChange(grade.id, e.target.value as GradeStatus)
                              }
                              aria-label={`${grade.courseName} 计入性质`}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-medium border-0 cursor-pointer focus:ring-2 focus:ring-primary-300 ${getStatusStyle(
                                status
                              )}`}
                            >
                              {STATUS_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-3 text-center">
                            {counted ? (
                              <select
                                value={grade.gradePoint}
                                onChange={(e) =>
                                  handleGradePointChange(grade.id, parseFloat(e.target.value))
                                }
                                className={`px-2 py-0.5 rounded-md text-xs font-semibold border-0 cursor-pointer focus:ring-2 focus:ring-primary-300 ${getGradeStyle(
                                  grade.gradePoint
                                )}`}
                              >
                                {ALL_GRADE_POINTS.map((gp) => (
                                  <option key={gp} value={gp}>
                                    {gp.toFixed(1)}
                                  </option>
                                ))}
                              </select>
                            ) : status === 'pass_fail' ? (
                              <select
                                value={isPassFailGradeFailed(grade.rawGradeText) ? 'NP' : 'P'}
                                onChange={(e) =>
                                  updateGrade(grade.id, {
                                    gradeStatus: 'pass_fail',
                                    rawGradeText: e.target.value,
                                    gradePoint: 0,
                                  })
                                }
                                aria-label={`${grade.courseName} 通过结果`}
                                className={`px-2 py-0.5 rounded-md text-xs font-semibold border-0 cursor-pointer focus:ring-2 focus:ring-primary-300 ${
                                  isPassFailGradeFailed(grade.rawGradeText)
                                    ? 'bg-red-50 text-red-600'
                                    : 'bg-emerald-50 text-emerald-700'
                                }`}
                              >
                                <option value="P">通过 P</option>
                                <option value="NP">不通过 NP</option>
                              </select>
                            ) : (
                              <span className="text-[11px] font-mono text-gray-400">
                                {grade.rawGradeText || '—'}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-center">
                            <button
                              onClick={() => removeGrade(grade.id)}
                              className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-red-500 transition-all"
                              aria-label={`删除 ${grade.courseName}`}
                            >
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                              </svg>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
