import { useState } from 'react';
import type { FutureCourse, Grade } from '../../types/grade';
import { formatSemesterLabel, normalizeSemesterCode } from '../../types/grade';
import type { ReconciliationItem } from '../../utils/courseReconciliation';

interface ReconciliationBannerProps {
  items: ReconciliationItem[];
  onRemoveCourses: (courses: FutureCourse[]) => void;
  onMarkAsRetake: (courseId: string, matchedGrade: Grade) => void;
  onDismissAll: (courseIds: string[]) => void;
}

export function ReconciliationBanner({
  items,
  onRemoveCourses,
  onMarkAsRetake,
  onDismissAll,
}: ReconciliationBannerProps) {
  // 记录用户手动切换过的勾选覆盖项；未手动切换的项直接派生自 item.defaultSelected
  const [selectionOverrides, setSelectionOverrides] = useState<Record<string, boolean>>({});

  if (items.length === 0) return null;

  const isSelected = (item: ReconciliationItem): boolean =>
    selectionOverrides[item.futureCourse.id] ?? item.defaultSelected;

  const selectedItems = items.filter(isSelected);

  const toggleItem = (item: ReconciliationItem) => {
    const id = item.futureCourse.id;
    const current = isSelected(item);
    setSelectionOverrides((prev) => ({ ...prev, [id]: !current }));
  };

  const handleCleanup = () => {
    if (selectedItems.length === 0) return;
    onRemoveCourses(selectedItems.map((it) => it.futureCourse));
  };

  const kindBadge = (kind: ReconciliationItem['kind']) => {
    switch (kind) {
      case 'exact_completed':
        return { text: '已出成绩', cls: 'bg-red-100 text-red-700' };
      case 'semester_passed':
        return { text: '学期已过', cls: 'bg-red-100 text-red-700' };
      case 'fuzzy_completed':
        return { text: '疑似已出成绩', cls: 'bg-amber-100 text-amber-800' };
      case 'stale_manual':
        return { text: '历史遗留', cls: 'bg-gray-200 text-gray-700' };
    }
  };

  return (
    <div className="rounded-2xl bg-amber-50/90 border border-amber-300/80 shadow-xs overflow-hidden">
      <div className="px-5 py-4 border-b border-amber-200/70 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center flex-shrink-0 mt-0.5">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
            </svg>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-amber-950">
              检测到 {items.length} 门未来课程可能已出成绩或已过期
            </h3>
            <p className="text-xs text-amber-800/90 mt-0.5">
              保留已出成绩的课程会导致未来 CGPA 与学分重复计算，建议确认后一键清理（支持撤销）
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onDismissAll(items.map((it) => it.futureCourse.id))}
            className="px-3 py-1.5 text-xs font-medium text-amber-800 bg-white/80 hover:bg-white border border-amber-200 rounded-lg transition-colors"
          >
            全部保留
          </button>
          <button
            type="button"
            onClick={handleCleanup}
            disabled={selectedItems.length === 0}
            className="px-3.5 py-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-40 rounded-lg shadow-xs transition-colors"
          >
            清理选中（{selectedItems.length}）
          </button>
        </div>
      </div>

      <div className="divide-y divide-amber-200/50 bg-white/60">
        {items.map((item) => {
          const { futureCourse, matchedGrade } = item;
          const badge = kindBadge(item.kind);
          const checked = isSelected(item);

          return (
            <div
              key={futureCourse.id}
              className="px-5 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <label className="flex items-start gap-3 flex-1 min-w-[240px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleItem(item)}
                  className="mt-0.5 w-4 h-4 rounded text-amber-600 focus:ring-amber-500"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-gray-900">
                      {futureCourse.courseName}
                    </span>
                    {futureCourse.courseCode && (
                      <span className="text-[11px] font-mono text-gray-400">
                        {futureCourse.courseCode}
                      </span>
                    )}
                    <span className="text-xs text-gray-500">
                      {futureCourse.credits} 学分
                    </span>
                    {futureCourse.semester && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 font-mono">
                        {formatSemesterLabel(futureCourse.semester)}
                      </span>
                    )}
                    <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${badge.cls}`}>
                      {badge.text}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 mt-1">{item.reason}</p>
                </div>
              </label>

              {matchedGrade && !futureCourse.isRetake && (
                <button
                  type="button"
                  onClick={() => {
                    onMarkAsRetake(futureCourse.id, {
                      ...matchedGrade,
                      semester: normalizeSemesterCode(matchedGrade.semester) || matchedGrade.semester,
                    });
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200/70 rounded-lg transition-colors flex-shrink-0"
                >
                  改为重修并保留
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
